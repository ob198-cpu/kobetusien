#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""個別支援計画 書類管理システム（単独で動く版）

Python 3.11 の標準ライブラリだけで動きます。
    python server.py            … http://localhost:8930 で起動
    python server.py --seed     … 架空の利用者を入れてから起動

・職員の画面（一覧・登録・差し替え）は、このPCのブラウザからだけ使えます。
・スマホからは、署名用の一時URL（/s/…）だけが開けます。
"""
import argparse
import base64
import hashlib
import json
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BASE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(BASE, "public")
DATA = os.environ.get("KSK_DATA_DIR") or os.path.join(BASE, "data")
UPLOADS = os.path.join(DATA, "uploads")
DB_PATH = os.path.join(DATA, "kobetsu.db")

JST = timezone(timedelta(hours=9))
MAX_JSON = 2 * 1024 * 1024
MAX_PDF = 20 * 1024 * 1024
MAX_SIGN_IMAGE = 600 * 1024
SIGN_TOKEN_MINUTES = 30

# ── 運用ルール（ここを変えると全体に効く） ─────────────────────────
# True: 前の段階が「完了（署名が要る段階は署名済み）」でないと、次の段階を完了にできない
STRICT_FLOW = True
# 計画期間の終わり・始まりの何日前から「お知らせ」を出すか
RENEW_DAYS = 30
# 計画の見直し（次の期の①モニタリング）は、期間の開始日から数えて何か月以内か（就労移行支援は3か月に1回以上）
REVIEW_MONTHS = 3

STAGES = {
    1: {"name": "前回計画のモニタリング", "short": "モニタリング", "date_label": "モニタリング実施日", "sign": True},
    2: {"name": "アセスメント", "short": "アセスメント", "date_label": "作成年月日", "sign": False},
    3: {"name": "個別支援計画書【原案】", "short": "計画書 原案", "date_label": "作成年月日", "sign": False},
    4: {"name": "担当者会議 議事録", "short": "会議 議事録", "date_label": "開催日", "sign": True},
    5: {"name": "個別支援計画書（確定）", "short": "計画書 確定", "date_label": "作成年月日", "sign": True},
}
ROLES = {"honnin": "本人", "sabikan": "サービス管理責任者"}
RECIPIENTS = {"honnin": "本人", "soudan": "相談支援事業者"}
DELIVERY_METHODS = ("手渡し", "郵送", "電子メールなど", "該当なし")


def sign_statements(stage, role):
    """署名の前に本人・サービス管理責任者が確かめる文。同意した文は署名と一緒に残す。"""
    out = []
    if stage == 5:
        out.append({"key": "plan", "text": "個別支援計画の内容について説明を受け、同意します。" if role == "honnin"
                    else "個別支援計画の内容を本人に説明しました。"})
    if role == "honnin":
        out.append({"key": "esign", "text": "紙への署名の代わりに、この画面での電子サインを使うことを承諾します。"})
    return out


SCHEMA = """
CREATE TABLE IF NOT EXISTS clients(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, kana TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cycles(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  label TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  no_prev_monitoring INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(client_id, label));
CREATE TABLE IF NOT EXISTS documents(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_id INTEGER NOT NULL REFERENCES cycles(id),
  stage INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(cycle_id, stage));
CREATE TABLE IF NOT EXISTS versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('system','handwritten')),
  status TEXT NOT NULL CHECK(status IN ('draft','done')),
  doc_date TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '{}',
  reason TEXT NOT NULL DEFAULT '',
  file_name TEXT, file_stored TEXT, file_sha256 TEXT, file_size INTEGER,
  paper_sign_honnin TEXT, paper_sign_sabikan TEXT,
  recorded_at TEXT NOT NULL,
  UNIQUE(document_id, seq));
CREATE TABLE IF NOT EXISTS signatures(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  version_id INTEGER NOT NULL REFERENCES versions(id),
  role TEXT NOT NULL CHECK(role IN ('honnin','sabikan')),
  signer_name TEXT NOT NULL,
  image_png BLOB NOT NULL,
  image_sha256 TEXT NOT NULL,
  sign_date TEXT NOT NULL,
  signed_at TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  statement TEXT NOT NULL DEFAULT '',
  UNIQUE(version_id, role));
CREATE TABLE IF NOT EXISTS deliveries(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES versions(id),
  recipient TEXT NOT NULL CHECK(recipient IN ('honnin','soudan')),
  delivered_on TEXT NOT NULL, method TEXT NOT NULL,
  to_name TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  recorded_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pads(
  id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, closed_at TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sign_requests(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  document_id INTEGER NOT NULL, version_id INTEGER NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, closed_at TEXT);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, action TEXT NOT NULL,
  cycle_id INTEGER, entity TEXT NOT NULL, entity_id INTEGER,
  detail TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);

-- 版・署名・記録簿は、あとから書き換えも削除もできない
CREATE TRIGGER IF NOT EXISTS versions_no_update BEFORE UPDATE ON versions
  BEGIN SELECT RAISE(ABORT, '版の記録は変更できません'); END;
CREATE TRIGGER IF NOT EXISTS versions_no_delete BEFORE DELETE ON versions
  BEGIN SELECT RAISE(ABORT, '版の記録は削除できません'); END;
CREATE TRIGGER IF NOT EXISTS signatures_no_update BEFORE UPDATE ON signatures
  BEGIN SELECT RAISE(ABORT, '署名の記録は変更できません'); END;
CREATE TRIGGER IF NOT EXISTS signatures_no_delete BEFORE DELETE ON signatures
  BEGIN SELECT RAISE(ABORT, '署名の記録は削除できません'); END;
CREATE TRIGGER IF NOT EXISTS deliveries_no_update BEFORE UPDATE ON deliveries
  BEGIN SELECT RAISE(ABORT, '渡した記録は変更できません'); END;
CREATE TRIGGER IF NOT EXISTS deliveries_no_delete BEFORE DELETE ON deliveries
  BEGIN SELECT RAISE(ABORT, '渡した記録は削除できません'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, '記録簿は変更できません'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, '記録簿は削除できません'); END;
"""

_lock = threading.RLock()
_db = None


class ApiError(Exception):
    def __init__(self, status, code, message, **extra):
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, extra


@contextmanager
def tx():
    """書き込みをひとまとまりにする。途中で想定外のエラーが起きたら全部取り消す。
    日付の違反などで断ったとき（ApiError）は、「拒否した」記録を残すため確定する。"""
    with _lock:
        c = db()
        c.execute("BEGIN IMMEDIATE")
        try:
            yield
        except ApiError:
            c.execute("COMMIT")
            raise
        except BaseException:
            c.execute("ROLLBACK")
            raise
        c.execute("COMMIT")


def now_ts():
    """サーバーの時計（日本時間）。画面や端末から送られた時刻は使わない。"""
    return datetime.now(JST).isoformat(timespec="seconds")


def today():
    return datetime.now(JST).date().isoformat()


def db():
    global _db
    if _db is None:
        os.makedirs(UPLOADS, exist_ok=True)
        _db = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
        _db.row_factory = sqlite3.Row
        _db.execute("PRAGMA foreign_keys=ON")
        _db.execute("PRAGMA journal_mode=WAL")
        _db.executescript(SCHEMA)
        if "statement" not in [r["name"] for r in _db.execute("PRAGMA table_info(signatures)")]:  # 前の版のデータを引き継ぐ
            _db.execute("ALTER TABLE signatures ADD COLUMN statement TEXT NOT NULL DEFAULT ''")
    return _db


def audit(action, entity, entity_id, detail, cycle_id=None):
    c = db()
    row = c.execute("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
    prev = row["hash"] if row else ""
    at = now_ts()
    dj = json.dumps(detail, ensure_ascii=False, sort_keys=True)
    h = hashlib.sha256("|".join([prev, at, action, entity, str(entity_id), dj]).encode("utf-8")).hexdigest()
    c.execute(
        "INSERT INTO audit_log(at,action,cycle_id,entity,entity_id,detail,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?)",
        (at, action, cycle_id, entity, entity_id, dj, prev, h),
    )


def parse_date(s, label):
    if not isinstance(s, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        raise ApiError(400, "bad_date", f"{label}を入力してください。")
    try:
        date.fromisoformat(s)
    except ValueError:
        raise ApiError(400, "bad_date", f"{label}が正しい日付ではありません。")
    return s


def add_months(d, n):
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12)
    last = (date(y + (m == 11), (m + 1) % 12 + 1, 1) - timedelta(days=1)).day
    return date(y, m + 1, min(d.day, last))


def jp(d):
    y, m, dd = d.split("-")
    return f"{int(y)}年{int(m)}月{int(dd)}日"


# ── 日付の順番チェック（保存・差し替え・署名のすべてがここを通る） ───────────

def stage_points(stage, doc_date, sign_dates, paper):
    """1つの段階が持つ日付の点。rank が小さいほど流れの前。"""
    st = STAGES[stage]
    pts = [{"key": f"{stage}:date", "rank": stage * 10, "stage": stage,
            "label": f"{'①②③④⑤'[stage - 1]}" + (st["date_label"] if stage == 1 else f"{st['short']}の{st['date_label']}"), "date": doc_date}]
    for role, d in (sign_dates or {}).items():
        if d:
            pts.append({"key": f"{stage}:sign:{role}", "rank": stage * 10 + 5, "stage": stage,
                        "label": f"{'①②③④⑤'[stage - 1]}{st['short']}の{ROLES[role]}の署名日" + ("（紙）" if paper else ""),
                        "date": d})
    return pts


def find_violations(points, changed_keys):
    """流れの前にある点の日付が、後ろの点の日付より新しければ違反。
    今回変えた点が関わる違反だけを返す。同じ日は可。"""
    out = []
    pts = sorted(points, key=lambda p: p["rank"])
    for i, a in enumerate(pts):
        for b in pts[i + 1:]:
            if a["rank"] < b["rank"] and a["date"] > b["date"] and (a["key"] in changed_keys or b["key"] in changed_keys):
                out.append({
                    "earlier": {"label": a["label"], "date": a["date"]},
                    "later": {"label": b["label"], "date": b["date"]},
                    "message": f"「{b['label']}」{jp(b['date'])} が、流れの前にある「{a['label']}」{jp(a['date'])} より前の日付になっています。",
                })
    return out


def current_version(document_id):
    return db().execute("SELECT * FROM versions WHERE document_id=? ORDER BY seq DESC LIMIT 1", (document_id,)).fetchone()


def doc_row(cycle_id, stage):
    return db().execute("SELECT * FROM documents WHERE cycle_id=? AND stage=?", (cycle_id, stage)).fetchone()


def sigs_of(version_id):
    return db().execute("SELECT * FROM signatures WHERE version_id=? ORDER BY id", (version_id,)).fetchall()


def stage_state(cycle_id, stage):
    d = doc_row(cycle_id, stage)
    v = current_version(d["id"]) if d else None
    signs = {}
    if v is not None:
        if v["kind"] == "handwritten":
            signs = {"honnin": v["paper_sign_honnin"], "sabikan": v["paper_sign_sabikan"]}
        else:
            signs = {s["role"]: s["sign_date"] for s in sigs_of(v["id"])}
    return d, v, signs


def is_complete(cycle, stage):
    if stage == 1 and cycle["no_prev_monitoring"]:
        return True
    d, v, signs = stage_state(cycle["id"], stage)
    if v is None or v["status"] != "done":
        return False
    if STAGES[stage]["sign"]:
        return all(signs.get(r) for r in ROLES)
    return True


def neighbor_cycles(cycle_id):
    """同じ利用者の、実施期間が1つ前の期と1つ後の期。"""
    c = db().execute("SELECT client_id FROM cycles WHERE id=?", (cycle_id,)).fetchone()
    rows = db().execute("SELECT * FROM cycles WHERE client_id=? ORDER BY period_start, id", (c["client_id"],)).fetchall()
    i = [r["id"] for r in rows].index(cycle_id)
    return (rows[i - 1] if i > 0 else None), (rows[i + 1] if i + 1 < len(rows) else None)


def chain_points(cycle_id, skip_stage=None):
    """この期の点に、前の期（すべて手前）と次の期（すべて後ろ）の点を足したもの。"""
    pts = own_points(cycle_id, skip_stage)
    prev, nxt = neighbor_cycles(cycle_id)
    for cy, off in ((prev, -100), (nxt, 100)):
        if cy is not None:
            for p in own_points(cy["id"]):
                pts.append(dict(p, key=f"c{cy['id']}:{p['key']}", rank=p["rank"] + off, label=f"{cy['label']}の{p['label']}"))
    return pts


def own_points(cycle_id, skip_stage=None):
    """完了している書類の日付と署名日を、流れの順に並べたもの。"""
    pts = []
    for stage in STAGES:
        if stage == skip_stage:
            continue
        d, v, signs = stage_state(cycle_id, stage)
        if v is None or v["status"] != "done":
            continue
        pts += stage_points(stage, v["doc_date"], signs if STAGES[stage]["sign"] else {}, v["kind"] == "handwritten")
    return pts


def check_stage_dates(cycle_id, stage, doc_date, sign_dates=None, paper=False):
    """ある段階の日付（と署名日）を入れ替えたと仮定して違反を探す。"""
    new = stage_points(stage, doc_date, sign_dates or {}, paper)
    return find_violations(chain_points(cycle_id, skip_stage=stage) + new, {p["key"] for p in new})


def check_new_signature(cycle_id, stage, role, sign_date):
    pts = chain_points(cycle_id)
    key = f"{stage}:sign:{role}"
    pts = [p for p in pts if p["key"] != key]
    st = STAGES[stage]
    pts.append({"key": key, "rank": stage * 10 + 5, "stage": stage,
                "label": f"{'①②③④⑤'[stage - 1]}{st['short']}の{ROLES[role]}の署名日", "date": sign_date})
    return find_violations(pts, {key})


def flow_block_reason(cycle, stage):
    """前の段階が終わっていなければ、その理由を返す。"""
    if not STRICT_FLOW or stage == 1:
        return None
    prev = stage - 1
    if is_complete(cycle, prev):
        return None
    st = STAGES[prev]
    d, v, signs = stage_state(cycle["id"], prev)
    mark = "①②③④⑤"[prev - 1]
    if v is None:
        return f"先に {mark}{st['name']} を登録してください。"
    if v["status"] != "done":
        return f"先に {mark}{st['name']} を「完了」にしてください。"
    return f"先に {mark}{st['name']} の署名（本人・サービス管理責任者）を済ませてください。"


# ── 取り出し ────────────────────────────────────────────────

def get_cycle(cycle_id):
    c = db().execute(
        "SELECT cy.*, cl.name AS client_name, cl.kana AS client_kana, cl.start_date AS client_start "
        "FROM cycles cy JOIN clients cl ON cl.id=cy.client_id WHERE cy.id=?", (cycle_id,)).fetchone()
    if not c:
        raise ApiError(404, "not_found", "この期は見つかりません。")
    return c


def version_json(v, with_content=False):
    o = {k: v[k] for k in ("id", "seq", "kind", "status", "doc_date", "reason", "file_name", "file_sha256",
                           "file_size", "paper_sign_honnin", "paper_sign_sabikan", "recorded_at")}
    o["signatures"] = [{"id": s["id"], "role": s["role"], "role_label": ROLES[s["role"]], "signer_name": s["signer_name"],
                        "sign_date": s["sign_date"], "signed_at": s["signed_at"], "image_sha256": s["image_sha256"],
                        "statement": s["statement"]}
                       for s in sigs_of(v["id"])]
    if with_content:
        o["content"] = json.loads(v["content"] or "{}")
    return o


def deliveries_of(version_id):
    return [dict(r, recipient_label=RECIPIENTS[r["recipient"]]) for r in db().execute(
        "SELECT * FROM deliveries WHERE version_id=? ORDER BY id", (version_id,)).fetchall()]


def review_notice(c, nxt, fixed, td):
    """3か月に1回以上の見直しができているか。期間の開始日から数える。"""
    due = (add_months(date.fromisoformat(c["period_start"]), REVIEW_MONTHS) - timedelta(days=1)).isoformat()
    v = stage_state(nxt["id"], 1)[1] if nxt is not None and not nxt["no_prev_monitoring"] else None
    done = v["doc_date"] if v is not None and v["status"] == "done" else None
    if done:
        if done > due:
            return "ng", f"見直しが{REVIEW_MONTHS}か月を過ぎています（期限{jp(due)}、{nxt['label']}のモニタリング実施日{jp(done)}）。"
        return None
    if fixed and td.isoformat() > due:
        return "ng", f"{jp(due)}までに必要な見直し（次の期の①モニタリング）の記録がありません。"
    if c["period_end"] > due:
        return "warn", f"計画期間が{REVIEW_MONTHS}か月を超えています。{jp(due)}までに見直し（次の期の①モニタリング）が必要です。"
    return None


def client_notices(client_id):
    """計画期間の空白・重なり、更新の時期、確定の遅れを期ごとに並べる。保存は止めない。"""
    rows = db().execute("SELECT * FROM cycles WHERE client_id=? ORDER BY period_start, id", (client_id,)).fetchall()
    out = {r["id"]: [] for r in rows}
    td = date.fromisoformat(today())
    for i, c in enumerate(rows):
        add = lambda level, text: out[c["id"]].append({"level": level, "text": text})
        start, end = date.fromisoformat(c["period_start"]), date.fromisoformat(c["period_end"])
        if i > 0:
            p = rows[i - 1]
            gap = (start - date.fromisoformat(p["period_end"])).days - 1
            if gap > 0:
                add("ng", f"計画期間に{gap}日の空白があります（{p['label']}は{jp(p['period_end'])}まで、{c['label']}は{jp(c['period_start'])}から）。")
            elif gap < 0:
                add("ng", f"計画期間が{p['label']}と{-gap}日重なっています（{p['label']}は{jp(p['period_end'])}まで、{c['label']}は{jp(c['period_start'])}から）。")
        fixed = is_complete(c, 5)
        if not fixed and td > end:
            add("ng", f"{c['label']}は計画の確定（署名）が済まないまま、期間が終わっています。")
        elif not fixed and td >= start:
            add("ng", f"{c['label']}はもう始まっていますが、計画の確定（署名）が済んでいません。")
        elif not fixed and (start - td).days <= RENEW_DAYS:
            add("warn", f"{c['label']}はあと{(start - td).days}日で始まります。計画の確定（署名）がまだです。")
        if fixed:
            _, v, signs = stage_state(c["id"], 5)
            last = max([v["doc_date"]] + [d for d in signs.values() if d])
            if last > c["period_start"]:
                add("warn", f"計画の確定（署名）が{jp(last)}で、期間の開始日{jp(c['period_start'])}より後になっています。")
            got = {x["recipient"] for x in deliveries_of(v["id"])}
            miss = [label for k, label in RECIPIENTS.items() if k not in got]
            if miss:
                add("warn", f"{c['label']}の計画書を{'と'.join(miss)}に渡した記録がありません。")
        rv = review_notice(c, rows[i + 1] if i + 1 < len(rows) else None, fixed, td)
        if rv:
            add(*rv)
        if i == len(rows) - 1:
            left = (end - td).days
            if left < 0:
                add("ng", f"計画期間は{jp(c['period_end'])}で終わっています。次の期がまだありません。")
            elif left <= RENEW_DAYS:
                add("warn", f"計画期間はあと{left}日（{jp(c['period_end'])}まで）です。次の期の準備を始めてください。")
    return out


def cycle_detail(cycle_id):
    c = get_cycle(cycle_id)
    stages = []
    for stage, st in STAGES.items():
        d = doc_row(cycle_id, stage)
        vs = db().execute("SELECT * FROM versions WHERE document_id=? ORDER BY seq DESC", (d["id"],)).fetchall() if d else []
        cur = vs[0] if vs else None
        skipped = bool(stage == 1 and c["no_prev_monitoring"])
        signed_roles = []
        if cur is not None:
            if cur["kind"] == "handwritten":
                signed_roles = [r for r in ROLES if cur[f"paper_sign_{r}"]]
            else:
                signed_roles = [s["role"] for s in sigs_of(cur["id"])]
        stages.append({
            "stage": stage, "name": st["name"], "short": st["short"], "date_label": st["date_label"],
            "needs_sign": st["sign"], "skipped": skipped,
            "document_id": d["id"] if d else None,
            "current": version_json(cur, True) if cur else None,
            "versions": [version_json(v) for v in vs],
            "signed_roles": signed_roles,
            "complete": is_complete(c, stage),
            "blocked_reason": flow_block_reason(c, stage),
            "deliveries": deliveries_of(cur["id"]) if stage == 5 and cur else [],
        })
    prev = neighbor_cycles(cycle_id)[0]
    prev_plan = prev_draft = None
    if prev:
        dv = stage_state(prev["id"], 3)[1]
        if dv is not None and dv["kind"] == "system":  # 手書きPDFの版は、画面の内容が古いので写さない
            prev_draft = json.loads(dv["content"] or "{}")
        pd = doc_row(prev["id"], 5)
        pv = current_version(pd["id"]) if pd else None
        if pv is not None and pv["kind"] == "system":
            prev_plan = json.loads(pv["content"] or "{}")
    return {
        "cycle": {k: c[k] for k in c.keys()},
        "stages": stages, "notices": client_notices(c["client_id"])[cycle_id], "prev_plan": prev_plan, "prev_draft": prev_draft, "today": today(), "roles": ROLES,
        "audit": [dict(r) for r in db().execute(
            "SELECT id,at,action,entity,entity_id,detail,hash FROM audit_log WHERE cycle_id=? ORDER BY id DESC LIMIT 200",
            (cycle_id,)).fetchall()],
    }


def state():
    clients = [dict(r) for r in db().execute("SELECT * FROM clients ORDER BY kana, id").fetchall()]
    for cl in clients:
        cl["cycles"] = []
        notices = client_notices(cl["id"])
        for cy in db().execute("SELECT * FROM cycles WHERE client_id=? ORDER BY id", (cl["id"],)).fetchall():
            o = dict(cy)
            o["progress"] = [is_complete(cy, s) for s in STAGES]
            o["notices"] = notices[cy["id"]]
            cl["cycles"].append(o)
    r = db().execute("SELECT value FROM settings WHERE key='office_name'").fetchone()
    return {"clients": clients, "today": today(), "office_name": r["value"] if r else ""}


def document_list(stage):
    """書類の種類ごとの一覧（全利用者）。"""
    out = []
    for d in db().execute(
            "SELECT d.id,d.cycle_id,d.created_at,c.label,c.client_id,cl.name,cl.kana FROM documents d "
            "JOIN cycles c ON c.id=d.cycle_id JOIN clients cl ON cl.id=c.client_id WHERE d.stage=? ORDER BY d.id DESC", (stage,)).fetchall():
        vs = db().execute("SELECT id,kind,status,doc_date FROM versions WHERE document_id=? ORDER BY seq DESC", (d["id"],)).fetchall()
        if not vs:
            continue
        cur, files = vs[0], [v["id"] for v in vs if v["kind"] == "handwritten"]
        signed = len(ROLES) if cur["kind"] == "handwritten" else len(sigs_of(cur["id"]))
        out.append({"id": d["id"], "cycle_id": d["cycle_id"], "client_id": d["client_id"], "client_name": d["name"], "kana": d["kana"],
                    "cycle_label": d["label"], "status": cur["status"], "kind": cur["kind"], "doc_date": cur["doc_date"], "created_at": d["created_at"],
                    "files": len(files), "file_id": files[0] if files else None, "needs_sign": STAGES[stage]["sign"], "signed": signed})
    return {"documents": out}


# ── 書き込み ────────────────────────────────────────────────

def ensure_doc(cycle_id, stage):
    d = doc_row(cycle_id, stage)
    if d:
        return d
    db().execute("INSERT INTO documents(cycle_id,stage,created_at) VALUES(?,?,?)", (cycle_id, stage, now_ts()))
    return doc_row(cycle_id, stage)


def require_stage(cycle, stage):
    if stage not in STAGES:
        raise ApiError(400, "bad_stage", "段階の指定が正しくありません。")
    if stage == 1 and cycle["no_prev_monitoring"]:
        raise ApiError(409, "skipped", "この期は「前回計画なし」のため、モニタリングは登録しません。")


def reject(cycle_id, stage, action, violations, detail):
    audit(action + ".rejected", "document", None, {"stage": stage, **detail, "violations": [v["message"] for v in violations]}, cycle_id)
    raise ApiError(422, "date_order", "日付の順番が合っていません。直すまで保存できません。", violations=violations)


def save_document(body):
    cycle = get_cycle(int(body.get("cycle_id", 0)))
    stage = int(body.get("stage", 0))
    require_stage(cycle, stage)
    status = body.get("status")
    if status not in ("draft", "done"):
        raise ApiError(400, "bad_status", "ステータスが正しくありません。")
    doc_date = parse_date(body.get("doc_date"), STAGES[stage]["date_label"])
    content = body.get("content") or {}
    if not isinstance(content, dict):
        raise ApiError(400, "bad_content", "内容の形式が正しくありません。")
    if content.get("use_start"):
        parse_date(content["use_start"], "利用開始日")
    if content.get("birth"):
        parse_date(content["birth"], "生年月日")
        if content["birth"] > doc_date:
            raise ApiError(422, "birth", f"生年月日（{jp(content['birth'])}）が、{STAGES[stage]['date_label']}（{jp(doc_date)}）より後になっています。")
    if content.get("iv_date"):
        parse_date(content["iv_date"], "面接した日")
        if content["iv_date"] > doc_date:
            raise ApiError(422, "interview", f"面接した日（{jp(content['iv_date'])}）が、{STAGES[stage]['date_label']}（{jp(doc_date)}）より後になっています。")
    with tx():
        d, cur, _ = stage_state(cycle["id"], stage)
        if cur is not None and cur["status"] == "done":
            raise ApiError(409, "locked", "完了した書類は画面から書き換えられません。内容を直すときは「手書きPDFで差し替え」を使ってください。")
        if status == "done":
            why = flow_block_reason(cycle, stage)
            if why:
                raise ApiError(409, "flow", why)
            if doc_date > today():
                raise ApiError(422, "future", f"{STAGES[stage]['date_label']}が今日より先の日付です。完了にできるのは今日までの日付です。")
        violations = check_stage_dates(cycle["id"], stage, doc_date)
        if violations:
            reject(cycle["id"], stage, "version.save", violations, {"doc_date": doc_date, "status": status})
        d = ensure_doc(cycle["id"], stage)
        seq = (cur["seq"] + 1) if cur else 1
        ts = now_ts()
        c = db().execute(
            "INSERT INTO versions(document_id,seq,kind,status,doc_date,content,recorded_at) VALUES(?,?,?,?,?,?,?)",
            (d["id"], seq, "system", status, doc_date, json.dumps(content, ensure_ascii=False), ts))
        audit("version.save", "version", c.lastrowid,
              {"stage": stage, "seq": seq, "status": status, "doc_date": doc_date,
               "content_sha256": hashlib.sha256(json.dumps(content, ensure_ascii=False, sort_keys=True).encode()).hexdigest()},
              cycle["id"])
    return {"ok": True, "recorded_at": ts, "version_id": c.lastrowid}


def replace_with_pdf(q, pdf):
    cycle = get_cycle(int(q.get("cycle_id", "0")))
    stage = int(q.get("stage", "0"))
    require_stage(cycle, stage)
    st = STAGES[stage]
    doc_date = parse_date(q.get("doc_date"), f"{st['date_label']}（紙に書いた日付）")
    reason = (q.get("reason") or "").strip()
    if not reason:
        raise ApiError(400, "no_reason", "差し替えの理由を入力してください。")
    signs = {}
    if st["sign"]:
        for r in ROLES:
            signs[r] = parse_date(q.get(f"sign_{r}"), f"紙に書かれた{ROLES[r]}の署名日")
    if len(pdf) < 100 or not pdf.startswith(b"%PDF-"):
        raise ApiError(400, "not_pdf", "PDFファイルを選んでください。")
    td = today()
    for label, dv in [(st["date_label"], doc_date)] + [(f"{ROLES[r]}の署名日", v) for r, v in signs.items()]:
        if dv > td:
            raise ApiError(422, "future", f"{label}が今日より先の日付です。")
    with tx():
        d, cur, _ = stage_state(cycle["id"], stage)
        if cur is None:
            raise ApiError(409, "no_original", "差し替える元の書類がありません。まず画面から登録してください。")
        why = flow_block_reason(cycle, stage)
        if why:
            raise ApiError(409, "flow", why)
        violations = check_stage_dates(cycle["id"], stage, doc_date, signs, paper=True)
        if violations:
            reject(cycle["id"], stage, "version.replace", violations, {"doc_date": doc_date, **{f"sign_{k}": v for k, v in signs.items()}})
        stored = uuid.uuid4().hex + ".pdf"
        with open(os.path.join(UPLOADS, stored), "wb") as f:
            f.write(pdf)
        sha = hashlib.sha256(pdf).hexdigest()
        name = os.path.basename((q.get("filename") or "handwritten.pdf").replace("\\", "/"))[:120]
        ts = now_ts()
        c = db().execute(
            "INSERT INTO versions(document_id,seq,kind,status,doc_date,content,reason,file_name,file_stored,file_sha256,file_size,"
            "paper_sign_honnin,paper_sign_sabikan,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (d["id"], cur["seq"] + 1, "handwritten", "done", doc_date, cur["content"], reason, name, stored, sha, len(pdf),
             signs.get("honnin"), signs.get("sabikan"), ts))
        db().execute("UPDATE sign_requests SET closed_at=? WHERE document_id=? AND closed_at IS NULL", (ts, d["id"]))
        audit("version.replace", "version", c.lastrowid,
              {"stage": stage, "seq": cur["seq"] + 1, "replaces_version": cur["id"], "doc_date": doc_date,
               "uploaded_at": ts, "file_name": name, "file_sha256": sha, "file_size": len(pdf), "reason": reason,
               **{f"paper_sign_{k}": v for k, v in signs.items()}}, cycle["id"])
    return {"ok": True, "recorded_at": ts, "version_id": c.lastrowid}


def add_delivery(body):
    """確定した計画書を、本人・相談支援事業者に渡した記録。直すときは書き直さず、もう1件足す。"""
    cycle = get_cycle(int(body.get("cycle_id", 0)))
    rc, method = body.get("recipient"), body.get("method")
    if rc not in RECIPIENTS:
        raise ApiError(400, "bad_recipient", "渡した相手を選んでください。")
    if method not in DELIVERY_METHODS or (method == "該当なし" and rc != "soudan"):
        raise ApiError(400, "bad_method", "渡した方法を選んでください。")
    day = parse_date(body.get("delivered_on"), "確かめた日" if method == "該当なし" else "渡した日")
    to_name, note = (str(body.get(k) or "").strip()[:200] for k in ("to_name", "note"))
    if method == "該当なし" and not note:
        raise ApiError(400, "no_note", "該当しない理由を備考に書いてください（例：セルフプランのため）。")
    if rc == "soudan" and method != "該当なし" and not to_name:
        raise ApiError(400, "no_name", "相談支援事業者の名前を入力してください。")
    with tx():
        if not is_complete(cycle, 5):
            raise ApiError(409, "not_fixed", "計画書の確定と署名が済んでから記録してください。")
        _, v, signs = stage_state(cycle["id"], 5)
        last = max([v["doc_date"]] + list(signs.values()))
        if day > today():
            raise ApiError(422, "future", "今日より先の日付は記録できません。")
        if day < last:
            raise ApiError(422, "delivery_order", f"渡した日（{jp(day)}）が、計画書の確定（署名）の日（{jp(last)}）より前になっています。")
        ts = now_ts()
        c = db().execute("INSERT INTO deliveries(version_id,recipient,delivered_on,method,to_name,note,recorded_at) VALUES(?,?,?,?,?,?,?)",
                         (v["id"], rc, day, method, to_name, note, ts))
        audit("delivery.create", "delivery", c.lastrowid, {"stage": 5, "version_id": v["id"], "recipient": rc, "delivered_on": day,
                                                           "method": method, "to_name": to_name, "note": note}, cycle["id"])
    return {"ok": True, "recorded_at": ts}


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.0.2.1", 9))  # 送信はしない。使う出口のアドレスを知るだけ
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


def qr_matrix(text):
    """QRコードの白黒の表を返す（同梱の qrencoder.py を使う）。"""
    try:
        import qrencoder
        qr = qrencoder.QRCode(None, qrencoder.QRErrorCorrectLevel.M)
        qr.addData(text)
        qr.make()
        n = qr.getModuleCount()
        return [[1 if qr.isDark(r, c) else 0 for c in range(n)] for r in range(n)]
    except Exception:
        return None


def create_sign_request(body, port, close_others=True):
    cycle = get_cycle(int(body.get("cycle_id", 0)))
    stage = int(body.get("stage", 0))
    require_stage(cycle, stage)
    if not STAGES[stage]["sign"]:
        raise ApiError(400, "no_sign", "この書類に署名はありません。")
    with tx():
        d, cur, signs = stage_state(cycle["id"], stage)
        if cur is None or cur["status"] != "done":
            raise ApiError(409, "not_done", "署名は、書類を「完了」にしてから行います。")
        if cur["kind"] == "handwritten":
            raise ApiError(409, "paper", "手書きPDFの版は、紙の署名日が記録されています。スマホ署名は使いません。")
        if all(signs.get(r) for r in ROLES):
            raise ApiError(409, "signed", "この書類は署名が済んでいます。")
        token = secrets.token_urlsafe(24)
        ts = now_ts()
        exp = (datetime.now(JST) + timedelta(minutes=SIGN_TOKEN_MINUTES)).isoformat(timespec="seconds")
        if close_others:  # iPadの署名アプリからのときは、スマホ用に出したURLを止めない
            db().execute("UPDATE sign_requests SET closed_at=? WHERE document_id=? AND closed_at IS NULL", (ts, d["id"]))
        c = db().execute("INSERT INTO sign_requests(token,document_id,version_id,created_at,expires_at) VALUES(?,?,?,?,?)",
                         (token, d["id"], cur["id"], ts, exp))
        audit("sign_request.create", "sign_request", c.lastrowid, {"stage": stage, "version_id": cur["id"], "expires_at": exp}, cycle["id"])
    url = f"http://{lan_ip()}:{port}/s/{token}"
    return {"ok": True, "url": url, "local_url": f"http://localhost:{port}/s/{token}", "expires_at": exp, "qr": qr_matrix(url)}


def load_sign_request(token):
    r = db().execute("SELECT * FROM sign_requests WHERE token=?", (token,)).fetchone()
    if not r:
        raise ApiError(404, "no_token", "この署名用のURLは使えません。職員に新しいURLを出してもらってください。")
    if r["closed_at"]:
        raise ApiError(410, "closed", "この署名用のURLは終了しています。")
    if r["expires_at"] < now_ts():
        raise ApiError(410, "expired", f"この署名用のURLは期限（{SIGN_TOKEN_MINUTES}分）が切れました。職員に新しいURLを出してもらってください。")
    d = db().execute("SELECT * FROM documents WHERE id=?", (r["document_id"],)).fetchone()
    cur = current_version(d["id"])
    if cur["id"] != r["version_id"]:
        raise ApiError(410, "changed", "書類が更新されたため、このURLは使えません。")
    return r, d, cur


def sign_info(token):
    with _lock:
        r, d, cur = load_sign_request(token)
        cycle = get_cycle(d["cycle_id"])
        done = {s["role"]: s for s in sigs_of(cur["id"])}
        td = today()
        content = json.loads(cur["content"] or "{}")
        roles = []
        for role, label in ROLES.items():
            s = done.get(role)
            roles.append({
                "role": role, "label": label, "signed": bool(s), "signed_at": s["signed_at"] if s else None,
                "default_name": cycle["client_name"] if role == "honnin" else (content.get("sabikan") or ""),
                "violations": [] if s else check_new_signature(cycle["id"], d["stage"], role, td),
                "statements": sign_statements(d["stage"], role),
            })
        return {"client_name": cycle["client_name"], "cycle_label": cycle["label"], "stage": d["stage"],
                "doc_name": STAGES[d["stage"]]["name"], "date_label": STAGES[d["stage"]]["date_label"],
                "doc_date": cur["doc_date"], "today": td, "expires_at": r["expires_at"], "roles": roles}


def do_sign(token, body, user_agent):
    with _lock:
        load_sign_request(token)  # URLが無効なら、中身を見る前に断る
    role = body.get("role")
    if role not in ROLES:
        raise ApiError(400, "bad_role", "署名する人を選んでください。")
    name = (body.get("signer_name") or "").strip()[:60]
    if not name:
        raise ApiError(400, "no_name", "お名前を入力してください。")
    img = body.get("image") or ""
    prefix = "data:image/png;base64,"
    if not img.startswith(prefix):
        raise ApiError(400, "bad_image", "署名の画像が受け取れませんでした。")
    try:
        png = base64.b64decode(img[len(prefix):], validate=True)
    except Exception:
        raise ApiError(400, "bad_image", "署名の画像が受け取れませんでした。")
    if not png.startswith(b"\x89PNG\r\n\x1a\n") or len(png) > MAX_SIGN_IMAGE:
        raise ApiError(400, "bad_image", "署名の画像が受け取れませんでした。")
    if int(body.get("strokes") or 0) < 1:
        raise ApiError(400, "empty", "署名が書かれていません。")
    with tx():
        r, d, cur = load_sign_request(token)
        if db().execute("SELECT 1 FROM signatures WHERE version_id=? AND role=?", (cur["id"], role)).fetchone():
            raise ApiError(409, "signed", f"{ROLES[role]}の署名はすでに済んでいます。")
        statements = sign_statements(d["stage"], role)
        agreed = body.get("agreed") or []
        if not isinstance(agreed, list) or any(x["key"] not in agreed for x in statements):
            raise ApiError(400, "not_agreed", "署名の前に、確認の文を読んでチェックを入れてください。")
        statement = "\n".join(x["text"] for x in statements)
        sign_date = today()  # 署名日はサーバーの今日。端末から送られた日付は使わない
        violations = check_new_signature(d["cycle_id"], d["stage"], role, sign_date)
        if violations:
            audit("signature.rejected", "document", d["id"], {"stage": d["stage"], "role": role, "sign_date": sign_date,
                                                              "violations": [v["message"] for v in violations]}, d["cycle_id"])
            raise ApiError(422, "date_order", "日付の順番が合わないため、今日の日付では署名できません。", violations=violations)
        ts = now_ts()
        sha = hashlib.sha256(png).hexdigest()
        c = db().execute(
            "INSERT INTO signatures(document_id,version_id,role,signer_name,image_png,image_sha256,sign_date,signed_at,user_agent,statement) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)", (d["id"], cur["id"], role, name, png, sha, sign_date, ts, (user_agent or "")[:200], statement))
        audit("signature.create", "signature", c.lastrowid,
              {"stage": d["stage"], "version_id": cur["id"], "role": role, "signer_name": name, "sign_date": sign_date,
               "image_sha256": sha, "statement": statement}, d["cycle_id"])
        n = db().execute("SELECT COUNT(*) AS n FROM signatures WHERE version_id=?", (cur["id"],)).fetchone()["n"]
        if n >= len(ROLES):
            db().execute("UPDATE sign_requests SET closed_at=? WHERE id=?", (ts, r["id"]))
    return {"ok": True, "signed_at": ts, "sign_date": sign_date, "all_done": n >= len(ROLES)}


# ── iPadの署名アプリ ──────────────────────────────────────
# PCで発行したURLを開いた端末だけが使える。渡すのは、署名を待っている人の名前と書類名・日付だけ。
PAD_SEEN = {}  # 端末が最後に見に来た時刻（表示用。保存はしない）


def create_pad(port):
    token = secrets.token_urlsafe(24)
    with tx():
        c = db().execute("INSERT INTO pads(token,created_at) VALUES(?,?)", (token, now_ts()))
        audit("pad.create", "pad", c.lastrowid, {})
    url = f"http://{lan_ip()}:{port}/pad/{token}"
    return {"ok": True, "id": c.lastrowid, "url": url, "local_url": f"http://localhost:{port}/pad/{token}", "qr": qr_matrix(url)}


def pad_list():
    rows = db().execute("SELECT id,created_at FROM pads WHERE closed_at IS NULL ORDER BY id").fetchall()
    return {"pads": [{"id": r["id"], "created_at": r["created_at"], "last_seen": PAD_SEEN.get(r["id"])} for r in rows]}


def revoke_pad(pad_id):
    with tx():
        n = db().execute("UPDATE pads SET closed_at=? WHERE id=? AND closed_at IS NULL", (now_ts(), pad_id)).rowcount
        if not n:
            raise ApiError(404, "not_found", "つないでいる端末が見つかりません。")
        audit("pad.revoke", "pad", pad_id, {})
    return {"ok": True}


def load_pad(token):
    r = db().execute("SELECT * FROM pads WHERE token=? AND closed_at IS NULL", (token,)).fetchone()
    if not r:
        raise ApiError(410, "pad_closed", "この端末は、つながっていません。PCの「iPad署名アプリ」で、もう一度つないでください。")
    PAD_SEEN[r["id"]] = now_ts()
    return r


def pad_people(token):
    """署名を待っている人の一覧。人を選ぶと、その人が署名する書類が出る。"""
    with _lock:
        load_pad(token)
        people = {}
        for d in db().execute(
                "SELECT d.id,d.cycle_id,d.stage,c.label,c.client_id,cl.name,cl.kana FROM documents d JOIN cycles c ON c.id=d.cycle_id "
                "JOIN clients cl ON cl.id=c.client_id ORDER BY cl.kana, cl.id, c.id, d.stage").fetchall():
            if not STAGES[d["stage"]]["sign"]:
                continue
            cur = current_version(d["id"])
            if cur is None or cur["status"] != "done" or cur["kind"] != "system":
                continue
            signed = {s["role"] for s in sigs_of(cur["id"])}
            sabikan = (json.loads(cur["content"] or "{}").get("sabikan") or "").strip()
            for role in ROLES:
                if role in signed:
                    continue
                key = f"c{d['client_id']}" if role == "honnin" else f"s{sabikan}"
                p = people.setdefault(key, {"key": key, "role": role, "role_label": "利用者" if role == "honnin" else ROLES[role],
                                            "name": d["name"] if role == "honnin" else (sabikan or "（氏名が未記入）"),
                                            "kana": d["kana"] if role == "honnin" else "", "docs": []})
                p["docs"].append({"cycle_id": d["cycle_id"], "stage": d["stage"], "doc_name": STAGES[d["stage"]]["name"], "cycle_label": d["label"],
                                  "client_name": d["name"], "date_label": STAGES[d["stage"]]["date_label"], "doc_date": cur["doc_date"]})
        return {"people": sorted(people.values(), key=lambda p: p["role"] != "honnin"), "today": today()}


def pad_open(token, body, port):
    with _lock:
        load_pad(token)
        r = create_sign_request(body, port, close_others=False)
    return {"ok": True, "token": re.split(r"[/#]", r["local_url"])[-1]}


def verify_audit_chain():
    prev, n = "", 0
    for r in db().execute("SELECT * FROM audit_log ORDER BY id").fetchall():
        h = hashlib.sha256("|".join([prev, r["at"], r["action"], r["entity"], str(r["entity_id"]), r["detail"]]).encode("utf-8")).hexdigest()
        if r["prev_hash"] != prev or r["hash"] != h:
            return {"ok": False, "broken_at": r["id"], "count": n}
        prev, n = h, n + 1
    return {"ok": True, "count": n}


def seed():
    """架空の利用者（実在の人物ではありません）。"""
    if db().execute("SELECT COUNT(*) AS n FROM clients").fetchone()["n"]:
        return
    t = datetime.now(JST).date()
    people = [("見本 太郎", "ミホン タロウ"), ("架空 花子", "カクウ ハナコ"), ("例示 次郎", "レイジ ジロウ")]
    for i, (name, kana) in enumerate(people):
        c = db().execute("INSERT INTO clients(name,kana,start_date,created_at) VALUES(?,?,?,?)",
                         (name, kana, (t - timedelta(days=120 + 30 * i)).isoformat(), now_ts()))
        audit("client.create", "client", c.lastrowid, {"name": name})
        start = (t.replace(day=1) + timedelta(days=32)).replace(day=1)  # 来月1日から
        end = (start + timedelta(days=92)).replace(day=1) - timedelta(days=1)
        label = "第1期" if i == 0 else f"第{i + 1}期"
        cy = db().execute("INSERT INTO cycles(client_id,label,period_start,period_end,no_prev_monitoring,created_at) VALUES(?,?,?,?,?,?)",
                          (c.lastrowid, label, start.isoformat(), end.isoformat(), 1 if i == 0 else 0, now_ts()))
        audit("cycle.create", "cycle", cy.lastrowid, {"label": label}, cy.lastrowid)


# ── HTTP ────────────────────────────────────────────────────

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon"}


class Handler(BaseHTTPRequestHandler):
    server_version = "Kobetsu/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if os.environ.get("KSK_QUIET"):
            return
        sys.stderr.write("%s %s\n" % (now_ts(), fmt % args))

    # 職員の画面は、このPCからの接続だけ
    def is_local(self):
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def send_bytes(self, status, body, ctype, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, obj, status=200):
        self.send_bytes(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def read_body(self, limit):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            left = n if n <= 200 * 1024 * 1024 else 0  # 断る文面が相手に届くよう、読み捨ててから返す
            while left > 0:
                chunk = self.rfile.read(min(left, 1024 * 1024))
                if not chunk:
                    break
                left -= len(chunk)
            raise ApiError(413, "too_large", f"ファイルが大きすぎます（上限 {limit // (1024 * 1024)}MB）。")
        return self.rfile.read(n) if n else b""

    def read_json(self):
        raw = self.read_body(MAX_JSON)
        try:
            o = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            raise ApiError(400, "bad_json", "送られたデータが読めませんでした。")
        if not isinstance(o, dict):
            raise ApiError(400, "bad_json", "送られたデータが読めませんでした。")
        return o

    def guard_staff(self):
        if not self.is_local():
            raise ApiError(403, "local_only", "この画面は事業所のPCからだけ使えます。")
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc != self.headers.get("Host"):
            raise ApiError(403, "bad_origin", "別のサイトからの操作は受け付けません。")

    def handle_any(self, method):
        try:
            u = urlparse(self.path)
            path = u.path
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            if path.startswith("/api/"):
                self.route_api(method, path, q)
            elif method == "GET":
                self.route_static(path)
            else:
                raise ApiError(404, "not_found", "見つかりません。")
        except ApiError as e:
            self.close_connection = True  # 本文を読み残したまま次の要求を受けない
            self.send_json({"error": e.code, "message": e.message, **e.extra}, e.status)
        except (ValueError, TypeError) as e:
            self.send_json({"error": "bad_request", "message": "入力の形式が正しくありません。"}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # 想定外
            sys.stderr.write(f"ERROR {type(e).__name__}: {e}\n")
            self.send_json({"error": "server", "message": "サーバーでエラーが起きました。"}, 500)

    def do_GET(self):
        self.handle_any("GET")

    def do_POST(self):
        self.handle_any("POST")

    def route_static(self, path):
        if path.startswith("/s/"):
            path = "/sign.html"
        elif path.startswith("/pad/"):
            path = "/pad.html"
        elif path == "/pad-icon.png":  # iPadのホーム画面に置く絵
            pass
        elif not self.is_local():  # スマホなどからは署名ページ以外を出さない
            raise ApiError(403, "local_only", "この画面は事業所のPCからだけ使えます。")
        elif path == "/":
            path = "/index.html"
        full = os.path.normpath(os.path.join(PUBLIC, path.lstrip("/")))
        if not full.startswith(PUBLIC + os.sep) or not os.path.isfile(full):
            raise ApiError(404, "not_found", "見つかりません。")
        with open(full, "rb") as f:
            self.send_bytes(200, f.read(), MIME.get(os.path.splitext(full)[1], "application/octet-stream"))

    def route_api(self, method, path, q):
        port = self.server.server_address[1]
        # ── スマホから使える入口（一時URLを知っている人だけ） ──
        m = re.fullmatch(r"/api/sign/([A-Za-z0-9_-]{20,64})", path)
        if m:
            if method == "GET":
                return self.send_json(sign_info(m.group(1)))
            return self.send_json(do_sign(m.group(1), self.read_json(), self.headers.get("User-Agent")))
        m = re.fullmatch(r"/api/pad/([A-Za-z0-9_-]{20,64})(/open)?", path)
        if m:
            if method == "GET" and not m.group(2):
                return self.send_json(pad_people(m.group(1)))
            if method == "POST" and m.group(2):
                return self.send_json(pad_open(m.group(1), self.read_json(), port))
            raise ApiError(404, "not_found", "見つかりません。")
        # ── ここから下は職員の画面だけ ──
        self.guard_staff()
        if method == "GET":
            if path == "/api/state":
                return self.send_json(state())
            if path == "/api/documents":
                stage = int(q.get("stage", "0"))
                if stage not in STAGES:
                    raise ApiError(400, "bad_stage", "段階の指定が正しくありません。")
                return self.send_json(document_list(stage))
            m = re.fullmatch(r"/api/cycles/(\d+)", path)
            if m:
                return self.send_json(cycle_detail(int(m.group(1))))
            m = re.fullmatch(r"/api/files/(\d+)", path)
            if m:
                v = db().execute("SELECT * FROM versions WHERE id=?", (int(m.group(1)),)).fetchone()
                if not v or not v["file_stored"]:
                    raise ApiError(404, "not_found", "ファイルがありません。")
                with open(os.path.join(UPLOADS, v["file_stored"]), "rb") as f:
                    return self.send_bytes(200, f.read(), "application/pdf", {"Content-Disposition": "inline"})
            m = re.fullmatch(r"/api/signatures/(\d+)\.png", path)
            if m:
                s = db().execute("SELECT image_png FROM signatures WHERE id=?", (int(m.group(1)),)).fetchone()
                if not s:
                    raise ApiError(404, "not_found", "署名がありません。")
                return self.send_bytes(200, bytes(s["image_png"]), "image/png")
            if path == "/api/pads":
                return self.send_json(pad_list())
            if path == "/api/audit/verify":
                return self.send_json(verify_audit_chain())
            raise ApiError(404, "not_found", "見つかりません。")
        # POST
        if path == "/api/documents/replace":
            return self.send_json(replace_with_pdf(q, self.read_body(MAX_PDF)))
        body = self.read_json()
        if path == "/api/clients":
            name = (body.get("name") or "").strip()[:60]
            if not name:
                raise ApiError(400, "no_name", "利用者の氏名を入力してください。")
            sd = body.get("start_date") or ""
            if sd:
                parse_date(sd, "利用開始日")
            with tx():
                c = db().execute("INSERT INTO clients(name,kana,start_date,created_at) VALUES(?,?,?,?)",
                                 (name, (body.get("kana") or "").strip()[:60], sd, now_ts()))
                audit("client.create", "client", c.lastrowid, {"name": name})
            return self.send_json({"ok": True, "id": c.lastrowid})
        if path == "/api/pads":
            return self.send_json(create_pad(port))
        if path == "/api/pads/revoke":
            return self.send_json(revoke_pad(int(body.get("id", 0))))
        if path == "/api/settings":
            name = (body.get("office_name") or "").strip()[:60]
            with tx():
                db().execute("INSERT INTO settings(key,value) VALUES('office_name',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (name,))
                audit("settings.office_name", "settings", None, {"name": name})
            return self.send_json({"ok": True})
        if path == "/api/cycles":
            label = (body.get("label") or "").strip()[:20]
            if not label:
                raise ApiError(400, "no_label", "期（第1期・暫定期など）を入力してください。")
            ps, pe = parse_date(body.get("period_start"), "実施期間の開始日"), parse_date(body.get("period_end"), "実施期間の終了日")
            if ps > pe:
                raise ApiError(422, "period", "実施期間の終了日が開始日より前になっています。")
            with tx():
                cid = int(body.get("client_id", 0))
                if not db().execute("SELECT 1 FROM clients WHERE id=?", (cid,)).fetchone():
                    raise ApiError(404, "not_found", "利用者が見つかりません。")
                if db().execute("SELECT 1 FROM cycles WHERE client_id=? AND label=?", (cid, label)).fetchone():
                    raise ApiError(409, "dup", f"この利用者の「{label}」はすでにあります。")
                c = db().execute("INSERT INTO cycles(client_id,label,period_start,period_end,no_prev_monitoring,created_at) VALUES(?,?,?,?,?,?)",
                                 (cid, label, ps, pe, 1 if body.get("no_prev_monitoring") else 0, now_ts()))
                audit("cycle.create", "cycle", c.lastrowid, {"label": label, "period_start": ps, "period_end": pe,
                                                              "no_prev_monitoring": bool(body.get("no_prev_monitoring"))}, c.lastrowid)
            return self.send_json({"ok": True, "id": c.lastrowid})
        if path == "/api/check":
            cycle = get_cycle(int(body.get("cycle_id", 0)))
            stage = int(body.get("stage", 0))
            require_stage(cycle, stage)
            dd = parse_date(body.get("doc_date"), STAGES[stage]["date_label"])
            signs = {}
            for r in ROLES:
                if body.get(f"sign_{r}"):
                    signs[r] = parse_date(body.get(f"sign_{r}"), f"{ROLES[r]}の署名日")
            with _lock:
                return self.send_json({"ok": True, "violations": check_stage_dates(cycle["id"], stage, dd, signs, paper=bool(signs))})
        if path == "/api/documents/save":
            return self.send_json(save_document(body))
        if path == "/api/deliveries":
            return self.send_json(add_delivery(body))
        if path == "/api/sign-requests":
            return self.send_json(create_sign_request(body, port))
        raise ApiError(404, "not_found", "見つかりません。")


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # Windowsでは True だと使用中のポートにも重ねて開けてしまう
    daemon_threads = True


def main():
    ap = argparse.ArgumentParser(description="個別支援計画 書類管理システム")
    ap.add_argument("--port", type=int, default=8930)
    ap.add_argument("--local-only", action="store_true", help="このPCからだけつなげる（スマホ署名は使えなくなる）")
    ap.add_argument("--open", action="store_true", help="起動できたらブラウザで職員の画面を開く")
    ap.add_argument("--seed", action="store_true", help="架空の利用者を入れる（空のときだけ）")
    a = ap.parse_args()
    db()
    if a.seed:
        seed()
    host = "127.0.0.1" if a.local_only else "0.0.0.0"
    try:
        srv = Server((host, a.port), Handler)
    except OSError:
        print(f"起動できませんでした。すでに起動しているか、ポート {a.port} をほかのプログラムが使っています。")
        print("前に開いた黒い画面が残っていれば、そちらを使うか、閉じてからもう一度起動してください。")
        sys.exit(1)
    print(f"職員の画面:   http://localhost:{a.port}/")
    if not a.local_only:
        print(f"スマホ署名用: http://{lan_ip()}:{a.port}/s/…（画面の「スマホで署名」で発行）")
    print("止めるときは Ctrl+C")
    sys.stdout.flush()
    if a.open:
        import webbrowser
        threading.Timer(0.5, lambda: webbrowser.open(f"http://localhost:{a.port}/")).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
