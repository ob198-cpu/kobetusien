# -*- coding: utf-8 -*-
"""動作の確かめ（架空のデータ・一時フォルダで実行。本番のデータには触れない）
    python tests/test_flow.py
サーバーを別ポートで立ち上げ、画面を通さずに直接リクエストを送って、
サーバー側だけで拒否できることを確かめる。
"""
import base64, hashlib, json, os, sqlite3, struct, subprocess, sys, tempfile, time, urllib.request, urllib.error, urllib.parse, zlib
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import socket as _s
_k = _s.socket(); _k.bind(("127.0.0.1", 0)); PORT = _k.getsockname()[1]; _k.close()
TMP = tempfile.mkdtemp(prefix="ksk_test_")
os.environ["KSK_DATA_DIR"] = TMP
os.environ["KSK_QUIET"] = "1"
BASE = f"http://127.0.0.1:{PORT}"
JST = timezone(timedelta(hours=9))
T = datetime.now(JST).date()
D = lambda n: (T + timedelta(days=n)).isoformat()

results = []


def ok(name, cond, extra=""):
    results.append((name, bool(cond)))
    print(("  OK  " if cond else "  NG  ") + name + (f"  … {extra}" if extra else ""))


def req(method, path, body=None, raw=None, ctype="application/json", base=BASE):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(base + path, data=data, method=method, headers={"Content-Type": ctype} if data is not None else {})
    try:
        with urllib.request.urlopen(r, timeout=10) as res:
            b = res.read()
            return res.status, (json.loads(b) if res.headers.get("Content-Type", "").startswith("application/json") else b)
    except urllib.error.HTTPError as e:
        b = e.read()
        try:
            return e.code, json.loads(b)
        except Exception:
            return e.code, b


def png():
    """小さな白いPNG（署名画像の代わり）"""
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + b"\xff" * 30 for _ in range(10))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 30, 10, 0, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def pdf(text="handwritten"):
    return (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
            b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\n%" + text.encode() + b"\ntrailer<</Root 1 0 R>>\n%%EOF\n")


def save(cy, stage, status, d, content=None):
    return req("POST", "/api/documents/save", {"cycle_id": cy, "stage": stage, "status": status, "doc_date": d, "content": content or {"sabikan": "試験 管理者"}})


def replace(cy, stage, d, reason="記入誤りのため", sh=None, ss=None, body=None, name="手書き.pdf"):
    q = {"cycle_id": cy, "stage": stage, "doc_date": d, "reason": reason, "filename": name}
    if sh: q["sign_honnin"] = sh
    if ss: q["sign_sabikan"] = ss
    return req("POST", "/api/documents/replace?" + urllib.parse.urlencode(q), raw=body if body is not None else pdf(), ctype="application/pdf")


def sign_both(cy, stage):
    s, r = req("POST", "/api/sign-requests", {"cycle_id": cy, "stage": stage})
    assert s == 200, r
    token = r["url"].rsplit("/", 1)[1]
    img = "data:image/png;base64," + base64.b64encode(png()).decode()
    out = []
    for role, name in (("honnin", "試験 一郎"), ("sabikan", "試験 管理者")):
        out.append(req("POST", f"/api/sign/{token}", {"role": role, "signer_name": name, "image": img, "strokes": 3, "agreed": ["plan", "esign"]}))
    return token, r, out


proc = subprocess.Popen([sys.executable, os.path.join(ROOT, "server.py"), "--port", str(PORT)], env=os.environ.copy())
try:
    for _ in range(50):
        try:
            urllib.request.urlopen(BASE + "/api/state", timeout=1); break
        except Exception:
            time.sleep(0.2)

    print("■ 準備（架空の利用者）")
    s, r = req("POST", "/api/clients", {"name": "試験 一郎", "kana": "シケン イチロウ"}); cid = r["id"]
    s, r = req("POST", "/api/cycles", {"client_id": cid, "label": "第2期", "period_start": D(10), "period_end": D(100)}); cy = r["id"]
    ok("利用者と期を作れる", s == 200)

    print("■ 流れの順番")
    s, r = save(cy, 2, "done", D(0)); ok("①が済む前に②を完了にできない", s == 409 and r["error"] == "flow", r.get("message", ""))
    s, r = save(cy, 1, "draft", D(-3)); ok("①を作成中で保存できる", s == 200)
    t1 = r.get("recorded_at", "")
    s, r = save(cy, 1, "done", D(1)); ok("未来の日付では完了にできない", s == 422 and r["error"] == "future")
    s, r = save(cy, 1, "done", D(-3)); ok("①を完了で登録できる", s == 200)
    ok("登録日時がサーバーの時計で付く", r.get("recorded_at", "").startswith(T.isoformat()) and r["recorded_at"].endswith("+09:00"), r.get("recorded_at", ""))
    s, r = save(cy, 1, "done", D(-3)); ok("完了した書類は画面から書き換えられない", s == 409 and r["error"] == "locked")
    s, r = save(cy, 2, "done", D(0)); ok("①の署名が済む前に②を完了にできない", s == 409 and r["error"] == "flow", r.get("message", ""))

    print("■ 電子サイン")
    token, sr, out = sign_both(cy, 1)
    ok("本人とサビ管の署名を登録できる", all(x[0] == 200 for x in out))
    ok("署名日はサーバーの今日になる", out[0][1].get("sign_date") == T.isoformat(), out[0][1].get("signed_at", ""))
    s, r = req("GET", f"/api/sign/{token}"); ok("両方署名したらURLは使えなくなる", s == 410)
    s, r = req("POST", f"/api/sign/{'x' * 32}", {"role": "honnin"}); ok("でたらめなURLでは署名できない", s == 404)

    ok("署名用のQRコードが作られる", isinstance(sr.get("qr"), list) and len(sr["qr"]) >= 21, f"{len(sr.get('qr') or [])}マス")
    print("■ 日付の順番（さかのぼり）")
    s, r = save(cy, 2, "done", D(-1)); ok("②を①の署名日より前の日付にできない（完了）", s == 422 and r["error"] == "date_order", r.get("violations", [{}])[0].get("message", ""))
    s, r = save(cy, 2, "draft", D(-1)); ok("②を①の署名日より前の日付にできない（作成中でも）", s == 422 and r["error"] == "date_order")
    s, r = req("POST", "/api/check", {"cycle_id": cy, "stage": 2, "doc_date": D(-1)}); ok("事前の照会でも同じ違反が返る", s == 200 and len(r["violations"]) >= 1)
    s, r = save(cy, 2, "done", D(0)); ok("②を同じ日（今日）で登録できる", s == 200)
    s, r = save(cy, 3, "done", D(-2)); ok("③を②より前の日付にできない", s == 422)
    s, r = save(cy, 3, "done", D(0)); ok("③を登録できる", s == 200)
    s, r = save(cy, 4, "done", D(0)); ok("④を登録できる", s == 200)
    s, r = save(cy, 5, "done", D(0)); ok("④の署名が済む前に⑤を完了にできない", s == 409)
    token4, _, out = sign_both(cy, 4); ok("④に署名できる", all(x[0] == 200 for x in out))
    s, r = save(cy, 5, "done", D(-1)); ok("⑤を④より前の日付にできない", s == 422 and r["error"] == "date_order")
    s, r = save(cy, 5, "done", D(0)); ok("⑤を登録できる", s == 200)
    _, _, out = sign_both(cy, 5); ok("⑤に署名できる", all(x[0] == 200 for x in out))
    s, st = req("GET", "/api/state")
    prog = [c for c in st["clients"] if c["id"] == cid][0]["cycles"][0]["progress"]
    ok("5段階すべてが完了になる", prog == [True] * 5, str(prog))

    print("■ 手書きPDFの差し替え")
    s, r = replace(cy, 1, D(-5), body=b"this is not a pdf" * 20, sh=D(-4), ss=D(-4)); ok("PDFでないファイルは受け付けない", s == 400 and r["error"] == "not_pdf")
    s, r = replace(cy, 1, D(-5), reason="", sh=D(-4), ss=D(-4)); ok("理由が無いと受け付けない", s == 400)
    s, r = replace(cy, 1, D(-5)); ok("紙の署名日が無いと受け付けない", s == 400)
    s, r = replace(cy, 1, D(1), sh=D(1), ss=D(1)); ok("未来の日付は受け付けない", s == 422 and r["error"] == "future")
    s, r = replace(cy, 1, D(-5), sh=D(-6), ss=D(-4)); ok("紙の署名日が実施日より前だと拒否", s == 422 and r["error"] == "date_order", r.get("violations", [{}])[0].get("message", ""))
    body = pdf("monitoring-fix")
    s, r = replace(cy, 1, D(-5), sh=D(-4), ss=D(-4), body=body); ok("①を実施日（5日前）で差し替えできる", s == 200, r.get("recorded_at", ""))
    s, det = req("GET", f"/api/cycles/{cy}")
    st1 = det["stages"][0]
    ok("元の版が履歴に残る（3版：作成中→完了→手書き）", len(st1["versions"]) == 3 and st1["versions"][0]["kind"] == "handwritten" and st1["versions"][1]["kind"] == "system")
    ok("書類の日付は実施日、アップロード日時は今日として別々に残る", st1["current"]["doc_date"] == D(-5) and st1["current"]["recorded_at"].startswith(T.isoformat()))
    ok("元の版の電子サインも履歴に残る", len(st1["versions"][1]["signatures"]) == 2)
    s, fb = req("GET", f"/api/files/{st1['current']['id']}"); ok("保存したPDFが同じ中身で取り出せる", s == 200 and hashlib.sha256(fb).hexdigest() == st1["current"]["file_sha256"] == hashlib.sha256(body).hexdigest())
    s, r = replace(cy, 2, D(-6)); ok("②の差し替えで①より前の日付は拒否", s == 422 and r["error"] == "date_order")
    s, r = replace(cy, 2, D(-2)); ok("②を2日前で差し替えできる", s == 200)
    s, r = replace(cy, 1, D(-1), sh=D(-1), ss=D(-1)); ok("①を後ろの②より後の日付にする差し替えは拒否（後ろ側も見る）", s == 422 and r["error"] == "date_order", r.get("violations", [{}])[0].get("message", ""))
    s, r = replace(cy, 1, D(0), sh=D(0), ss=D(0)); ok("①にアップロード日（今日）を入れると拒否される", s == 422 and r["error"] == "date_order")

    print("■ スキャンに近いPDF（画像2ページ）")
    try:
        import numpy as np, cv2, fitz
        doc = fitz.open()
        rng = np.random.default_rng(1)
        for pg in range(2):
            img = np.full((1754, 1240), 245, np.uint8)  # A4・150dpi 相当の灰色がかった紙
            img = np.clip(img.astype(np.int16) + rng.integers(-6, 6, img.shape), 0, 255).astype(np.uint8)
            for i in range(14):  # 手書きに見立てた線
                pts = np.array([[120 + j * 40, 200 + i * 100 + int(18 * np.sin(j * 0.9 + i + pg))] for j in range(25)], np.int32)
                cv2.polylines(img, [pts], False, 40, 3, cv2.LINE_AA)
            okj, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])
            page = doc.new_page(width=595, height=842)
            page.insert_image(page.rect, stream=jpg.tobytes())
        scan = doc.tobytes(); doc.close()
        s, r = replace(cy, 3, D(-1), body=scan, name="計画書原案_スキャン.pdf"); ok("画像2ページのPDFで③を差し替えできる", s == 200, f"{len(scan) // 1024} KB")
        s, det = req("GET", f"/api/cycles/{cy}"); v3 = det["stages"][2]["current"]
        s, fb = req("GET", f"/api/files/{v3['id']}")
        back = fitz.open(stream=fb, filetype="pdf")
        ok("取り出したPDFが同じ中身で、2ページとして開ける", hashlib.sha256(fb).hexdigest() == hashlib.sha256(scan).hexdigest() and back.page_count == 2 and len(back[0].get_images()) == 1)
        back.close()
    except ImportError:
        print("  --  画像やPDFを作る部品（numpy / cv2 / fitz）が無いため、この確かめは飛ばした")

    print("■ 初回（前回計画なし）の期")
    s, r = req("POST", "/api/cycles", {"client_id": cid, "label": "暫定期", "period_start": D(10), "period_end": D(40), "no_prev_monitoring": True}); cy0 = r["id"]
    s, r = save(cy0, 1, "done", D(0)); ok("前回計画なしの期には①を登録しない", s == 409 and r["error"] == "skipped")
    s, r = save(cy0, 2, "done", D(0)); ok("②から始められる", s == 200)

    print("■ 期をまたいだ日付")
    s, r = req("POST", "/api/clients", {"name": "試験 三郎", "kana": "シケン サブロウ"}); c3 = r["id"]
    s, r = req("POST", "/api/cycles", {"client_id": c3, "label": "第2期", "period_start": D(100), "period_end": D(190)}); cyB = r["id"]
    s, r = req("POST", "/api/cycles", {"client_id": c3, "label": "第1期", "period_start": D(5), "period_end": D(99), "no_prev_monitoring": True}); cyA = r["id"]
    for stg in (2, 3, 4):
        save(cyA, stg, "done", D(0))
    sign_both(cyA, 4)
    s, r = save(cyA, 5, "done", D(0), {"sabikan": "試験 管理者", "long_goal": "前の期の長期目標"}); sign_both(cyA, 5)
    s, r = save(cyB, 1, "done", D(-1)); ok("次の期の①を、前の期の⑤より前の日付にできない", s == 422 and r["error"] == "date_order", r.get("violations", [{}])[0].get("message", ""))
    s, r = save(cyB, 1, "done", D(0)); ok("次の期の①を同じ日で登録できる", s == 200)
    s, det = req("GET", f"/api/cycles/{cyB}"); ok("次の期の①に、前の期の確定した計画の内容を引き継げる（作った順ではなく実施期間の順）", (det["prev_plan"] or {}).get("long_goal") == "前の期の長期目標")
    s, r = replace(cyB, 1, D(-2), sh=D(-2), ss=D(-2)); ok("次の期の①の差し替えでも、前の期より前の日付は拒否", s == 422 and r["error"] == "date_order")

    print("■ 計画期間と更新時期のお知らせ")
    def deliver(cy, rc, day=D(0), how="手渡し", name="架空相談室", note=""):
        return req("POST", "/api/deliveries", {"cycle_id": cy, "recipient": rc, "delivered_on": day, "method": how, "to_name": name, "note": note})
    def notes(periods, prep=None):
        s, r = req("POST", "/api/clients", {"name": "試験 期間"}); c = r["id"]; ids = []
        for i, (a, b) in enumerate(periods):
            s, r = req("POST", "/api/cycles", {"client_id": c, "label": f"第{i + 1}期", "period_start": D(a), "period_end": D(b), "no_prev_monitoring": True}); ids.append(r["id"])
        if prep: prep(ids)
        s, st = req("GET", "/api/state")
        return [[n["text"] for n in y["notices"]] for y in [x for x in st["clients"] if x["id"] == c][0]["cycles"]]
    def finish(i):
        for g in (2, 3, 4): save(i, g, "done", D(0))
        sign_both(i, 4); save(i, 5, "done", D(0)); sign_both(i, 5)
        for rc in ("honnin", "soudan"): deliver(i, rc)
    n = notes([(40, 99), (103, 190)]); ok("期間の空白（3日）を知らせる", any("3日の空白" in t for t in n[1]), n[1][0] if n[1] else "")
    n = notes([(40, 100), (99, 190)]); ok("期間の重なり（2日）を知らせる", any("2日重なって" in t for t in n[1]))
    n = notes([(40, 99), (100, 180)]); ok("すき間なく続く期間では何も出ない", n == [[], []], str(n))
    n = notes([(30, 120)]); ok("開始30日前から、未確定を知らせる", any("あと30日で始まります" in t for t in n[0]))
    n = notes([(31, 110)]); ok("開始31日前では、まだ出ない", n == [[]])
    n = notes([(-5, 60)]); ok("始まっているのに未確定の期を知らせる", any("もう始まっています" in t for t in n[0]))
    n = notes([(0, 30)], lambda i: finish(i[0])); ok("終了30日前から、次の期の準備を知らせる", any("あと30日" in t and "次の期" in t for t in n[0]) and len(n[0]) == 1, str(n[0]))
    n = notes([(-90, -1)], lambda i: finish(i[0])); ok("終わったのに次の期が無いことを知らせる", any("次の期がまだありません" in t for t in n[0]))
    n = notes([(-3, 80)], lambda i: finish(i[0])); ok("確定が開始日より後になったことを知らせる", any("より後になっています" in t for t in n[0]))

    print("■ 国の基準に合わせた記録")
    s, r = req("POST", "/api/clients", {"name": "試験 基準"}); kc = r["id"]
    s, r = req("POST", "/api/cycles", {"client_id": kc, "label": "第1期", "period_start": D(1), "period_end": D(60), "no_prev_monitoring": True}); k = r["id"]
    s, r = save(k, 2, "done", D(-1), {"iv_date": D(0)}); ok("面接した日が作成日より後なら拒否", s == 422 and r["error"] == "interview", r.get("message", ""))
    s, r = save(k, 2, "done", D(0), {"iv_date": D(0), "wish": "働きたい"}); ok("面接した日が同じ日なら登録できる", s == 200)
    req("POST", "/api/settings", {"office_name": "架空事業所"})
    s, st = req("GET", "/api/state"); ok("事業所名を登録できる", st["office_name"] == "架空事業所")
    s, r = req("GET", "/api/documents?stage=9"); ok("一覧：無い種類は拒否", s == 400)
    s, r = save(k, 3, "done", D(0), {"birth": D(1)}); ok("生年月日が作成日より後なら拒否", s == 422 and r["error"] == "birth", r.get("message", ""))
    save(k, 3, "done", D(0), {"birth": "1990-01-01", "address": "架空県見本市1-2-3"})
    s, r = req("POST", "/api/cycles", {"client_id": kc, "label": "第2期", "period_start": D(61), "period_end": D(120)})
    s2, ls = req("GET", "/api/documents?stage=3"); w = [x for x in ls["documents"] if x["cycle_id"] == k]
    ok("書類ごとの一覧に、状態・氏名・期・ファイル数が出る", len(w) == 1 and w[0]["status"] == "done" and w[0]["client_id"] == kc and w[0]["files"] == 0 and w[0]["cycle_label"], str(w)[:200])
    s, dt = req("GET", f"/api/cycles/{r['id']}"); ok("次の期の③に、前の期の原案の利用者情報を引き継げる", dt["prev_draft"]["address"] == "架空県見本市1-2-3")
    save(k, 4, "done", D(0)); sign_both(k, 4)
    s, r = deliver(k, "honnin"); ok("計画の確定前は、渡した記録を付けられない", s == 409)
    save(k, 5, "done", D(0))
    s, r = req("POST", "/api/sign-requests", {"cycle_id": k, "stage": 5}); tk = r["url"].rsplit("/", 1)[1]
    s, inf = req("GET", f"/api/sign/{tk}"); st_ = {x["role"]: [y["key"] for y in x["statements"]] for x in inf["roles"]}
    ok("⑤の署名画面に、同意と承諾の文が出る", st_ == {"honnin": ["plan", "esign"], "sabikan": ["plan"]}, inf["roles"][0]["statements"][0]["text"])
    im = "data:image/png;base64," + base64.b64encode(png()).decode()
    sg = lambda role, ag: req("POST", f"/api/sign/{tk}", {"role": role, "signer_name": "試験", "image": im, "strokes": 1, "agreed": ag})
    ok("同意のチェックが無い署名は拒否", sg("honnin", [])[1].get("error") == "not_agreed" and sg("honnin", ["esign"])[1].get("error") == "not_agreed")
    ok("電子サインの承諾が無い署名は拒否", sg("honnin", ["plan"])[1].get("error") == "not_agreed")
    ok("両方にチェックがあれば署名できる", sg("honnin", ["plan", "esign"])[0] == 200 and sg("sabikan", ["plan"])[0] == 200)
    s, dt = req("GET", f"/api/cycles/{k}"); stm = [x["statement"] for x in dt["stages"][4]["current"]["signatures"]]
    ok("同意した文が署名と一緒に残る", "同意します" in stm[0] and "承諾します" in stm[0] and "説明しました" in stm[1])
    ok("渡した記録が無いことを知らせる", any("本人と相談支援事業者に渡した記録がありません" in x["text"] for x in dt["notices"]))
    s, r = deliver(k, "honnin", D(-1)); ok("署名より前に渡した日付は拒否", s == 422 and r["error"] == "delivery_order", r.get("message", ""))
    s, r = deliver(k, "honnin", D(1)); ok("先の日付で渡した記録は拒否", s == 422)
    s, r = deliver(k, "soudan", how="該当なし", name=""); ok("該当なしは、理由が無ければ拒否", s == 400)
    ok("渡した記録を付けられる", deliver(k, "honnin")[0] == 200 and deliver(k, "soudan", how="該当なし", name="", note="セルフプランのため")[0] == 200)
    s, dt = req("GET", f"/api/cycles/{k}"); ok("記録を付けるとお知らせが消える", len(dt["stages"][4]["deliveries"]) == 2 and not any("渡した記録" in x["text"] for x in dt["notices"]))
    s, r = replace(k, 5, D(0), sh=D(0), ss=D(0)); ok("渡したあとでも⑤を手書きPDFで差し替えられる", s == 200)
    s, dt = req("GET", f"/api/cycles/{k}"); ok("⑤を差し替えると、渡した記録がもう一度要ると知らせる", dt["stages"][4]["deliveries"] == [] and any("渡した記録がありません" in x["text"] for x in dt["notices"]))
    ok("差し替えた版にも、渡した記録を付けられる", deliver(k, "honnin")[0] == 200)
    n = notes([(10, 200)]); ok("3か月を超える計画期間を知らせる", any("3か月を超えています" in t for t in n[0]), str(n[0]))
    n = notes([(-100, 60)], lambda i: finish(i[0])); ok("3か月以内の見直しの記録が無いことを知らせる", any("見直し" in t and "記録がありません" in t for t in n[0]), str(n[0]))

    print("■ iPadの署名アプリ")
    s, r = req("POST", "/api/clients", {"name": "試験 端末", "kana": "シケン タンマツ"}); pc = r["id"]
    s, r = req("POST", "/api/cycles", {"client_id": pc, "label": "第1期", "period_start": D(1), "period_end": D(60)}); pk = r["id"]
    s, r = req("POST", "/api/pads", {}); pt = r["url"].rsplit("/", 1)[1]; pid = r["id"]
    ppl = lambda: {(x["name"], x["role"]): x["docs"] for x in req("GET", f"/api/pad/{pt}")[1]["people"]}
    mine = lambda name, role: [x for x in ppl().get((name, role), []) if x["cycle_id"] == pk]
    save(pk, 1, "draft", D(0), {"sabikan": "端末 管理者"}); ok("作成中の書類は、iPadの一覧に出ない", not mine("試験 端末", "honnin"))
    save(pk, 1, "done", D(0), {"sabikan": "端末 管理者", "long_goal": "ひみつの本文"})
    ok("完了にすると、本人とサビ管の名前がiPadに出る", len(mine("試験 端末", "honnin")) == 1 and len(mine("端末 管理者", "sabikan")) == 1)
    ok("iPadの一覧に、書類の本文は出ない", "ひみつの本文" not in json.dumps(req("GET", f"/api/pad/{pt}")[1], ensure_ascii=False))
    s, qr_ = req("POST", "/api/sign-requests", {"cycle_id": pk, "stage": 1}); qt = qr_["url"].rsplit("/", 1)[1]
    s, o = req("POST", f"/api/pad/{pt}/open", {"cycle_id": pk, "stage": 1}); ok("名前を選ぶと署名の画面を開ける", s == 200 and req("GET", f"/api/sign/{o['token']}")[1]["client_name"] == "試験 端末")
    ok("iPadで開いても、スマホ用のURLは止まらない", req("GET", f"/api/sign/{qt}")[0] == 200)
    s, r = req("POST", f"/api/sign/{o['token']}", {"role": "honnin", "signer_name": "試験 端末", "image": im, "strokes": 2, "agreed": ["esign"]})
    ok("iPadの署名が書類に入り、一覧から名前が消える", s == 200 and [x["role"] for x in req("GET", f"/api/cycles/{pk}")[1]["stages"][0]["current"]["signatures"]] == ["honnin"] and not mine("試験 端末", "honnin") and mine("端末 管理者", "sabikan"))
    s, r = req("POST", f"/api/pad/{pt}/open", {"cycle_id": pk, "stage": 2}); ok("署名の無い書類はiPadから開けない", s == 400)
    ok("最後に使われた時刻が分かる", [x for x in req("GET", "/api/pads")[1]["pads"] if x["id"] == pid][0]["last_seen"])
    ok("でたらめなURLでは一覧が出ない", req("GET", "/api/pad/" + "x" * 32)[0] == 410)
    req("POST", "/api/pads/revoke", {"id": pid}); ok("つなぎを切ると、一覧も署名も使えない", req("GET", f"/api/pad/{pt}")[0] == 410 and req("POST", f"/api/pad/{pt}/open", {"cycle_id": pk, "stage": 1})[0] == 410)
    s, r = req("POST", "/api/pads", {}); pt2 = r["url"].rsplit("/", 1)[1]

    print("■ つなぎ先の制限")
    import socket
    sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sk.connect(("192.0.2.1", 9)); lan = sk.getsockname()[0]
    except OSError:
        lan = None
    sk.close()
    if lan and not lan.startswith("127."):
        s, r = req("GET", "/api/state", base=f"http://{lan}:{PORT}"); ok("PC以外のアドレスからは職員の画面のデータを取れない", s == 403, f"{lan} → {s}")
        s, r = req("GET", "/", base=f"http://{lan}:{PORT}"); ok("PC以外のアドレスからは一覧の画面も開けない", s == 403)
        s, r = req("GET", "/app.js", base=f"http://{lan}:{PORT}"); ok("PC以外のアドレスからは職員画面のプログラムも取れない", s == 403)
        L = f"http://{lan}:{PORT}"
        ok("iPadからは、署名アプリの画面と名前の一覧だけ開ける", req("GET", f"/pad/{pt2}", base=L)[0] == 200 and req("GET", f"/api/pad/{pt2}", base=L)[0] == 200 and req("GET", "/pad-icon.png", base=L)[0] == 200)
        ok("iPadからは、つなぐ設定や書類の中身は取れない", req("GET", "/api/pads", base=L)[0] == 403 and req("POST", "/api/pads", {}, base=L)[0] == 403 and req("GET", "/api/documents?stage=1", base=L)[0] == 403)
        s, r = req("POST", "/api/documents/replace?cycle_id=1&stage=1", raw=b"%PDF-" + b"0" * (21 * 1024 * 1024), ctype="application/pdf"); ok("20MBを超えるPDFは受け付けない", s == 413, str(s))
        s2, sr2 = req("POST", "/api/sign-requests", {"cycle_id": cy0, "stage": 4})
        s, r = req("GET", "/s/abc", base=f"http://{lan}:{PORT}"); ok("署名ページだけはLANのアドレスから開ける", s == 200 and b"<canvas" in r)
    else:
        print("  --  LANのアドレスが取れなかったため、この確かめは飛ばした")

    print("■ 変更できない記録")
    s, r = req("GET", "/api/audit/verify"); ok("記録簿のつながり（ハッシュ）が合っている", r.get("ok") is True, f"{r.get('count')}件")
    con = sqlite3.connect(os.path.join(TMP, "kobetsu.db"))
    for sql, name in [("UPDATE versions SET doc_date='2000-01-01'", "版の日付の書き換え"), ("DELETE FROM versions", "版の削除"),
                      ("UPDATE signatures SET sign_date='2000-01-01'", "署名日の書き換え"), ("DELETE FROM signatures", "署名の削除"),
                      ("UPDATE audit_log SET at='2000-01-01'", "記録簿の書き換え"), ("DELETE FROM audit_log", "記録簿の削除")]:
        try:
            con.execute(sql); con.commit(); ok(name + "はデータベースが拒否する", False)
        except sqlite3.DatabaseError as e:
            ok(name + "はデータベースが拒否する", True, str(e))
    n_rej = con.execute("SELECT COUNT(*) FROM audit_log WHERE action LIKE '%rejected'").fetchone()[0]
    ok("拒否した操作も記録簿に残る", n_rej >= 5, f"{n_rej}件")
    con.close()
finally:
    proc.terminate()
    proc.wait(timeout=10)

print("■ 署名日の拒否（判定の関数を直接。流れの制限を外した場合）")
sys.path.insert(0, ROOT)
os.environ["KSK_DATA_DIR"] = tempfile.mkdtemp(prefix="ksk_test2_")
import importlib
srv = importlib.import_module("server")
srv.STRICT_FLOW = False
c = srv.db().execute("INSERT INTO clients(name,kana,created_at) VALUES('試験 二郎','',?)", (srv.now_ts(),)).lastrowid
cy = srv.db().execute("INSERT INTO cycles(client_id,label,period_start,period_end,created_at) VALUES(?,?,?,?,?)", (c, "第2期", D(1), D(90), srv.now_ts())).lastrowid
srv.save_document({"cycle_id": cy, "stage": 1, "status": "done", "doc_date": D(-3), "content": {}})
srv.save_document({"cycle_id": cy, "stage": 2, "status": "done", "doc_date": D(-1), "content": {}})
tok = srv.create_sign_request({"cycle_id": cy, "stage": 1}, 1)["url"].rsplit("/", 1)[1]
info = srv.sign_info(tok)
ok("署名ページを開いた時点で違反が分かる", len(info["roles"][0]["violations"]) == 1, info["roles"][0]["violations"][0]["message"])
try:
    srv.do_sign(tok, {"role": "honnin", "signer_name": "試験 二郎", "image": "data:image/png;base64," + base64.b64encode(png()).decode(), "strokes": 2, "agreed": ["esign"]}, "test")
    ok("②が昨日の日付なのに①へ今日署名する操作は拒否", False)
except srv.ApiError as e:
    ok("②が昨日の日付なのに①へ今日署名する操作は拒否", e.code == "date_order", e.extra["violations"][0]["message"])
n0 = srv.db().execute("SELECT (SELECT COUNT(*) FROM versions)+(SELECT COUNT(*) FROM audit_log)").fetchone()[0]
_a = srv.audit
def _boom(*x, **k): raise RuntimeError("わざと起こしたエラー")
srv.audit = _boom
try:
    srv.save_document({"cycle_id": cy, "stage": 3, "status": "done", "doc_date": D(0), "content": {}})
except RuntimeError:
    pass
srv.audit = _a
ok("記録簿に書けなかったときは、書類の保存も取り消される", srv.db().execute("SELECT (SELECT COUNT(*) FROM versions)+(SELECT COUNT(*) FROM audit_log)").fetchone()[0] == n0)
pts = srv.stage_points(1, "2026-04-02", {"honnin": "2026-04-02", "sabikan": "2026-04-02"}, False) + srv.stage_points(2, "2026-04-03", {}, False) + \
      srv.stage_points(3, "2026-04-03", {}, False) + srv.stage_points(4, "2026-04-03", {"honnin": "2026-04-03", "sabikan": "2026-04-03"}, False) + \
      srv.stage_points(5, "2026-04-04", {"honnin": "2026-04-04", "sabikan": "2026-04-04"}, False)
ok("図の例（4/2→4/3→4/3→4/3→4/4）は違反なし", srv.find_violations(pts, {p["key"] for p in pts}) == [])
pts2 = [dict(p, date="2026-04-01") if p["key"] == "3:date" else p for p in pts]
ok("③だけ4/1にすると違反になる", len(srv.find_violations(pts2, {"3:date"})) >= 1)

import calendar
from datetime import date as _d
ok("月の足し算が月末・年またぎでも正しい", [srv.add_months(_d(*a), 3) for a in ((2026, 11, 30), (2027, 1, 1), (2026, 9, 30), (2026, 12, 31))] == [_d(2027, 2, 28), _d(2027, 4, 1), _d(2026, 12, 30), _d(2027, 3, 31)])
# 前の版のデータ（statement の列が無い）を開いても、署名が消えずに使えること
old = os.path.join(TMP, "old.db"); c0 = sqlite3.connect(old)
c0.executescript(srv.SCHEMA.replace("  statement TEXT NOT NULL DEFAULT '',\n", ""))
c0.executescript("INSERT INTO clients VALUES(1,'a','','','x'); INSERT INTO cycles VALUES(1,1,'第1期','2026-01-01','2026-03-31',0,'x'); INSERT INTO documents VALUES(1,1,1,'x');"
                 "INSERT INTO versions(id,document_id,seq,kind,status,doc_date,recorded_at) VALUES(1,1,1,'system','done','2026-01-01','x');"
                 "INSERT INTO signatures(document_id,version_id,role,signer_name,image_png,image_sha256,sign_date,signed_at) VALUES(1,1,'honnin','a',x'00','h','2026-01-01','x');")
c0.commit(); c0.close()
_p, _c = srv.DB_PATH, srv._db; srv.DB_PATH, srv._db = old, None
row = srv.db().execute("SELECT * FROM signatures").fetchone()
ok("前の版のデータを引き継げる", row["statement"] == "" and row["signer_name"] == "a" and len(srv.cycle_detail(1)["stages"]) == 5)
srv._db.close(); srv.DB_PATH, srv._db = _p, _c

ng = [n for n, v in results if not v]
print(f"\n結果: {len(results) - len(ng)} / {len(results)} 件 合格" + ("" if not ng else "　不合格: " + " / ".join(ng)))
sys.exit(1 if ng else 0)
