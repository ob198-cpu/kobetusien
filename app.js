'use strict';
// 個別支援計画 書類管理 ― 職員の画面
// 日付の順番の判定はこの端末側（server.py）で行い、この画面はその結果を表示する。

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MARK = '①②③④⑤';
const jp = (d) => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${+y}年${+m}月${+dd}日`; };
const ts = (t) => (t ? t.replace('T', ' ').replace(/\+09:00$/, '') : '');

const S = { clients: [], today: '', office: '', docs: [], clientId: null, cycleId: null, detail: null, stage: null, dateOk: true, dirty: false, navOpen: true, watch: null, pollTimer: null, filter: { st: '', cl: '', kana: '', sort: '', up: true } };
// 書類の呼び名（番号は日付の順。1=①モニタリング … 5=⑤計画書）
const DOCS = {
  1: { name: '個別支援計画モニタリング', menu: 'モニタリング', paper: 'モニタリング' },
  2: { name: 'アセスメントシート', paper: 'アセスメントシート' },
  3: { name: '個別支援計画書原案', paper: '個別支援計画書原案', detail: '個別支援計画書原案', band: '個別支援計画書原案　編集' },
  4: { name: '個別支援計画に係る会議　議事録', menu: '個別支援会議', paper: '個別支援計画に係る会議　議事録' },
  5: { name: '個別支援計画書', paper: '個別支援計画書', band: '個別支援計画書　編集' },
};

async function api(path, opt = {}) {
  const res = await fetch(path, opt);
  let data = {};
  try { data = await res.json(); } catch (e) { /* 空の応答 */ }
  if (!res.ok) { const err = new Error(data.message || '通信に失敗しました。'); err.data = data; err.status = res.status; throw err; }
  return data;
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// ── ポップアップ ─────────────────────────────
function showDateAlert(violations) {
  $('#alertList').innerHTML = violations.map((v) => `<li>${esc(v.message)}</li>`).join('');
  const d = $('#alertDlg'); if (!d.open) d.showModal();
}
$('#alertClose').onclick = () => { $('#alertDlg').close(); const bad = $('.bad'); if (bad) bad.focus(); };
function showMsg(title, body) { $('#msgTitle').textContent = title; $('#msgBody').textContent = body; const d = $('#msgDlg'); if (!d.open) d.showModal(); }
$('#msgClose').onclick = () => $('#msgDlg').close();
function handleError(e) {
  if (e.data && e.data.error === 'date_order') showDateAlert(e.data.violations || []);
  else showMsg('登録できませんでした', e.message);
}
function openForm(html, onReady) {
  const d = $('#formDlg'); $('#formDlgBody').innerHTML = html; if (!d.open) d.showModal(); if (onReady) onReady($('#formDlgBody'), d);
}
$('#formDlgBody').addEventListener('submit', (e) => e.preventDefault());
$('#formDlg').addEventListener('close', () => { if ($('#formDlg').open) return; clearInterval(S.pollTimer); S.pollTimer = null; });

// ── 書類の項目（画面の構成） ─────────────────────
const PLAN_ROWS = ['就労', '訓練', '生活'];
const ASSESS = [
  { head: '社会生活スキル', groups: [
    { name: '健康管理・日常生活管理', items: ['決められた通りに服薬することができる', '睡眠リズムが整っている', '決まった時間に起床、就寝ができる', '金銭管理ができる'] },
    { name: '対人スキル', items: ['挨拶ができる', '自分の説明ができる', '相手の話を聞くことができる'] },
    { name: '就労準備', items: ['働くことへの心構えがある', '一定時間仕事に耐える体力や精神力がある', '働くうえで家族等のサポートが得られる'] },
    { name: '基本的労働習慣', items: ['状況に応じた挨拶や返事ができる', '社会や職場の規則・ルールを理解し守ることができる'] },
    { name: '職業適性', items: ['集中力を維持して作業することができる', '自身の職業的な長所や課題が理解できている', '障がい特性への自己理解ができている'] },
  ] },
  // 身体面は元の画面の先頭2項目だけ確認できたため、3項目目以降は仮の項目
  { head: '身体面のアセスメント', groups: [
    { name: '基本動作', items: ['立ち上がり', '座位保持', '歩行', '階段の昇り降り', '手指を使う細かい作業'] },
  ] },
];
const MINUTES_TEMPLATE = '■本人のコメントおよび追加情報や職員の質問・コメント\n\n＜本人＞\n\n\n＜職員＞\n\n\n■総合的な支援方針について\n\n\n■長期目標について\n\n\n■短期目標について\n\n\n';

// ── 入力欄。編集では入力欄、詳細と印刷では文字だけにする ──────
const val = (v) => `<div class="v">${esc(v)}</div>`;
const inp = (k, c, ro, type = 'text', attr = '') => (ro ? val(type === 'date' ? jp(c[k]) : c[k]) : `<input type="${type}" data-k="${k}" value="${esc(c[k] ?? '')}" ${attr}>`);
const ta = (k, c, ro) => (ro ? val(c[k]) : `<textarea data-k="${k}">${esc(c[k] ?? '')}</textarea>`);
const sel = (k, c, ro, opts) => (ro ? val(c[k] || '-') : `<select data-k="${k}">${opts.map((o) => `<option value="${esc(o)}" ${(c[k] ?? '') === o ? 'selected' : ''}>${esc(o || '-')}</option>`).join('')}</select>`);
const small = (k, c, ro, unit, max) => (ro ? `<div class="unit">(${esc(c[k])}${unit})</div>` : `<div class="unit">(<input type="number" class="num" data-k="${k}" value="${esc(c[k] ?? '')}" min="1" max="${max}">${unit})</div>`);
// 灰色の見出し＋中身
const lab = (label, html, cls = '') => `<div class="lab ${cls}"><span>${label}：</span>${html}</div>`;
const box = (label, html, sub = '') => `<div class="gbox"><div class="gh">${label}${sub}</div><div class="gb">${html}</div></div>`;
const rowHead = (i, c, ro) => (ro ? esc(c[`h${i}`] || PLAN_ROWS[i]) : `<textarea class="rh" data-k="h${i}" aria-label="${i + 1}行目の見出し">${esc(c[`h${i}`] || PLAN_ROWS[i])}</textarea>`);
const rowName = (c, i) => (c[`h${i}`] || '').trim() || PLAN_ROWS[i];
// 書類の日付の欄（日付の順番はこの端末が確かめる）
const dateBox = (c, ro) => (ro ? val(jp(c._date)) : `<input type="date" id="docDate" value="${esc(c._date)}">`);
const clientName = (ro) => (ro ? val(S.detail.cycle.client_name) : `<input type="text" value="${esc(S.detail.cycle.client_name)}" disabled>`);
const paperHead = (right = '', center = false) => {
  const cy = S.detail.cycle; const d = DOCS[S.stage];
  return `<div class="phead"><div class="ptl ${center ? 'center' : ''}"><h2>${center ? `${d.paper}　(移行支援 ${esc(cy.label)})` : `移行支援 ${d.paper}　${esc(cy.label)}`}</h2>
  <p>実施期間：　${jp(cy.period_start)}　～　${jp(cy.period_end)}</p></div><div class="pright"><div class="office">${esc(S.office)}</div>${right}</div></div>`;
};
const IV_METHODS = ['', '対面', 'テレビ電話など', 'そのほか'];
const interviewRow = (c, ro) => `${lab('面接した日', inp('iv_date', c, ro, 'date'))}${lab('面接の方法', sel('iv_method', c, ro, IV_METHODS))}${lab('面接した人', inp('iv_by', c, ro))}`;

function formAssessment(c, ro) {
  let h = `${paperHead(`<div class="rbox"><div>利用者氏名：</div><div>${clientName(ro)}</div><div>記録者：</div><div>${inp('recorder', c, ro)}</div></div>`)}
  <div class="lrow">${lab('作成年月日', dateBox(c, ro))}</div>
  <table class="crit"><tr><th>評価基準<br>（参考）</th><td>A：問題なくできる、B：支援があればできる、C：特性的に困難<br>社会生活スキル：A（1点）、B（0.5点）、C（0点）として10点以上であれば就労可能と評価する<br>身体面：C（1点）、B（0.5点）、A（0点）として5点以上で施設利用の検討を行う</td></tr></table>
  <table class="assess">`;
  ASSESS.forEach((sec, si) => {
    h += `<tr><td class="cat" colspan="4">${esc(sec.head)}</td></tr>
    <tr class="hd"><th colspan="2">アセスメント内容</th><th class="res">結果</th><th class="help">課題をクリアするために、本人が必要だと思うこと<br>セルフケアの方法・スキルアップのための目標・助言など</th></tr>`;
    sec.groups.forEach((g, gi) => {
      g.items.forEach((it, ii) => {
        h += `<tr>${ii === 0 ? `<td class="grp" rowspan="${g.items.length}">${esc(g.name)}</td>` : ''}<td>${esc(it)}</td><td class="res">${sel(`a_${si}_${gi}_${ii}`, c, ro, ['', 'A', 'B', 'C'])}</td>${ii === 0 ? `<td class="help" rowspan="${g.items.length}">${ta(`c_${si}_${gi}`, c, ro)}</td>` : ''}</tr>`;
      });
    });
  });
  return `${h}</table><div class="lrow">${interviewRow(c, ro)}${lab('面接の目的を説明し、理解を得た', sel('iv_explained', c, ro, ['', 'はい']))}</div>
  <div class="two">${box('本人が希望する生活', ta('wish', c, ro))}${box('意思決定の支援で配慮したこと', ta('decision', c, ro), '<small>(必要なとき)</small>')}</div>`;
}
// 作成年月日の時点の年齢
function ageAt(birth, day) {
  if (!birth || !day || birth > day) return '';
  return String(+day.slice(0, 4) - +birth.slice(0, 4) - (day.slice(5) < birth.slice(5) ? 1 : 0));
}
// 診断名・住所・電話は、今お使いのシステムと同じく③原案だけに出す
function formPlan(c, ro) {
  const birth = ro ? val(c.birth ? `${jp(c.birth)}${c.age ? `（${c.age}歳）` : ''}` : '') : `${inp('birth', c, ro, 'date')}<div class="age">（<input type="text" class="num" data-k="age" value="${esc(c.age ?? '')}" readonly aria-label="年齢（作成日の時点）">歳）</div>`;
  let h = `${paperHead(`<div class="rbox one"><div>サービス管理責任者${ro ? '：' : ''}</div><div>${inp('sabikan', c, ro)}</div></div>`)}
  <div class="lrow">${lab('作成年月日', dateBox(c, ro))}</div>
  <div class="lrow three">${lab('利用者氏名', clientName(ro), 'st')}${lab('生年月日', birth, 'st')}${S.stage === 3 ? lab('診断名', inp('diagnosis', c, ro), 'st') : lab('利用開始日', inp('use_start', c, ro, 'date'), 'st')}</div>
  ${S.stage === 3 ? `<div class="lrow addr">${lab('住所', inp('address', c, ro), 'st')}${lab('電話', inp('phone', c, ro), 'st')}${lab('利用開始日', inp('use_start', c, ro, 'date'), 'st')}</div>` : ''}
  <div class="policy"><h4>支援における総合的な方針</h4>${ta('policy', c, ro)}</div>
  <div class="two">${box('長期目標', ta('long_goal', c, ro), small('long_years', c, ro, '年後', 9))}${box('短期目標', ta('short_goal', c, ro), small('short_months', c, ro, 'ヶ月後', 24))}</div>
  <table class="plan"><tr><th class="rhc"></th><th>短期目標</th><th>ご本人が取り組むこと</th><th>支援内容</th><th class="src">社会資源</th></tr>`;
  PLAN_ROWS.forEach((r, i) => { h += `<tr><th class="rhc">${rowHead(i, c, ro)}</th><td>${ta(`r${i}_goal`, c, ro)}</td><td>${ta(`r${i}_self`, c, ro)}</td><td>${ta(`r${i}_support`, c, ro)}</td><td>${ta(`r${i}_resource`, c, ro)}</td></tr>`; });
  return `${h}</table><div class="two">${box('本人の生活に対する意向', ta('wish_self', c, ro))}${box('家族の生活に対する意向', ta('wish_family', c, ro), ro ? '' : '<small>(聞けないときは理由を書く)</small>')}
  ${box('生活全般の質を向上させるための課題', ta('issues', c, ro))}${box('サービスを提供するうえでの留意事項', ta('cautions', c, ro))}</div>`;
}
function formMinutes(c, ro) {
  const names = (p, n) => (ro ? val([...Array(n).keys()].map((i) => (c[`${p}${i}`] || '').trim()).filter(Boolean).join('、')) : `<div class="names">${[...Array(n).keys()].map((i) => inp(`${p}${i}`, c, ro)).join('')}</div>`);
  return `${paperHead(`<div class="rbox day"><div>開催日</div><div>${dateBox(c, ro)}</div></div>`, true)}
  <div class="lrow mid">${lab('利用者氏名', clientName(ro))}${lab('サービス管理責任者', inp('sabikan', c, ro))}</div>
  <div class="bbox"><div>参加者</div><div>${names('p', 12)}</div></div><div class="bbox ${ro ? '' : 'abs'}"><div>欠席者</div><div>${names('x', 8)}</div></div>
  ${ro ? '' : '<button type="button" class="tpl" id="tplBtn">テンプレート読み出し</button>'}
  <div class="mbody">${ro ? val(c.body) : `<textarea data-k="body">${esc(c.body ?? '')}</textarea>`}</div>
  <div class="lrow">${lab('本人の出席', sel('attend', c, ro, ['', '同席', 'テレビ電話など', '欠席']))}${lab('同席でないときの理由', inp('attend_reason', c, ro), 'grow')}</div>
  ${box('会議で改めて確かめた本人の意向', ta('wish_confirm', c, ro))}`;
}
function formMonitoring(c, ro) {
  let h = `${paperHead(`<div class="rbox"><div>計画作成者${ro ? '：' : ''}</div><div>${inp('planner', c, ro)}</div><div>担当指導員${ro ? '：' : ''}</div><div>${inp('staff', c, ro)}</div></div>`)}
  <div class="lrow three">${lab('利用者氏名', clientName(ro))}${lab('モニタリング実施日', dateBox(c, ro))}${lab('サービス管理責任者', inp('sabikan', c, ro))}</div>
  <div class="two">${box('長期目標', ta('long_goal', c, ro), small('long_years', c, ro, '年後', 9))}${box('長期目標について振り返り', ta('long_review', c, ro))}
  ${box('短期目標', ta('short_goal', c, ro), small('short_months', c, ro, 'ヶ月後', 24))}${box('短期目標について振り返り', ta('short_review', c, ro))}</div>
  <table class="plan moni"><tr><th class="rhc"></th><th>目的</th><th>本人が取り組むこと</th><th>自己評価</th><th class="ev">評価</th><th>職員より</th></tr>`;
  PLAN_ROWS.forEach((r, i) => { h += `<tr><th class="rhc">${rowHead(i, c, ro)}</th><td>${ta(`m${i}_goal`, c, ro)}</td><td>${ta(`m${i}_self`, c, ro)}</td><td>${ta(`m${i}_selfeval`, c, ro)}</td><td>${sel(`m${i}_eval`, c, ro, ['', '達成', '一部達成', '未達成'])}</td><td>${ta(`m${i}_staff`, c, ro)}</td></tr>`; });
  return `${h}</table><div class="lrow">${interviewRow(c, ro)}${lab('家族などとの連絡', inp('iv_family', c, ro), 'grow')}</div>
  <div class="lrow">${lab('計画の見直しの結果', sel('review', c, ro, ['', '計画を変更する', '変更せず続ける']))}${lab('見直しの理由', inp('review_reason', c, ro), 'grow')}</div>`;
}
const FORMS = { 1: formMonitoring, 2: formAssessment, 3: formPlan, 4: formMinutes, 5: formPlan };

// 未記入の項目を探す（完了にする前の確認用。保存は止めない）
function missingItems(stage, c) {
  const out = []; const need = (k, label) => { if (!(c[k] || '').trim()) out.push(label); };
  if (stage === 1) {
    [['planner', '計画作成者'], ['staff', '担当指導員'], ['sabikan', 'サービス管理責任者'], ['long_years', '長期目標の年数'], ['short_months', '短期目標の月数'], ['long_goal', '長期目標'], ['long_review', '長期目標の振り返り'], ['short_goal', '短期目標'], ['short_review', '短期目標の振り返り'], ['iv_date', '面接した日'], ['iv_method', '面接の方法'], ['iv_by', '面接した人'], ['iv_family', '家族などとの連絡'], ['review', '計画の見直しの結果']].forEach((x) => need(...x));
    let any = false;
    PLAN_ROWS.forEach((r, i) => { if (!(c[`m${i}_goal`] || '').trim()) return; any = true; const n = rowName(c, i); need(`m${i}_selfeval`, `${n}の自己評価`); need(`m${i}_eval`, `${n}の評価`); need(`m${i}_staff`, `${n}の職員より`); });
    if (!any) out.push('目的（就労・訓練などの行）');
  } else if (stage === 2) {
    [['recorder', '記録者'], ['iv_date', '面接した日'], ['iv_method', '面接の方法'], ['iv_by', '面接した人'], ['iv_explained', '面接の目的の説明'], ['wish', '本人が希望する生活']].forEach((x) => need(...x));
    ASSESS.forEach((sec, si) => { let n = 0; sec.groups.forEach((g, gi) => g.items.forEach((_, ii) => { if (!c[`a_${si}_${gi}_${ii}`]) n += 1; })); if (n) out.push(`${sec.head}の結果 ${n}項目`); });
  } else if (stage === 4) {
    need('sabikan', 'サービス管理責任者');
    if (![...Array(12).keys()].some((i) => (c[`p${i}`] || '').trim())) out.push('参加者');
    need('attend', '本人の出席'); if (c.attend && c.attend !== '同席') need('attend_reason', '同席でないときの理由');
    need('wish_confirm', '会議で改めて確かめた本人の意向');
    if (!(c.body || '').trim() || c.body.trim() === MINUTES_TEMPLATE.trim()) out.push('議事録の本文');
  } else {
    [['birth', '生年月日'], ['use_start', '利用開始日']].concat(stage === 3 ? [['diagnosis', '診断名'], ['address', '住所'], ['phone', '電話']] : []).forEach((x) => need(...x));
    [['sabikan', 'サービス管理責任者'], ['wish_self', '本人の意向'], ['wish_family', '家族の意向'], ['policy', '総合的な方針'], ['issues', '生活全般の質を向上させるための課題'], ['long_goal', '長期目標'], ['short_goal', '短期目標'], ['cautions', '留意事項']].forEach((x) => need(...x));
    let any = false;
    PLAN_ROWS.forEach((r, i) => { if (!(c[`r${i}_goal`] || '').trim()) return; any = true; const n = rowName(c, i); need(`r${i}_self`, `${n}の本人が取り組むこと`); need(`r${i}_support`, `${n}の支援内容`); });
    if (!any) out.push('短期目標の行（就労・訓練など）');
  }
  return out;
}
// ③原案と⑤確定で書き方が違う項目
const PLAN_LABELS = { sabikan: 'サービス管理責任者', birth: '生年月日', use_start: '利用開始日', wish_self: '本人の意向', wish_family: '家族の意向', issues: '課題', cautions: '留意事項', policy: '総合的な方針', long_years: '長期目標の年数', long_goal: '長期目標', short_months: '短期目標の月数', short_goal: '短期目標' };
const ROW_PARTS = { goal: '短期目標', self: '本人が取り組むこと', support: '支援内容', resource: '社会資源' };
function planDiff(a, b) {
  const out = Object.keys(PLAN_LABELS).filter((k) => (a[k] || '').trim() !== (b[k] || '').trim()).map((k) => PLAN_LABELS[k]);
  PLAN_ROWS.forEach((_, i) => {
    if (rowName(a, i) !== rowName(b, i)) out.push(`${i + 1}行目の見出し`);
    Object.entries(ROW_PARTS).forEach(([p, l]) => { const k = `r${i}_${p}`; if ((a[k] || '').trim() !== (b[k] || '').trim()) out.push(`${rowName(b, i)}の${l}`); });
  });
  return out;
}
function confirmMissing(items) {
  return new Promise((resolve) => {
    openForm(`<h2>未記入の項目があります</h2><p>完了にすると、画面からは書き直せません。</p><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <div class="dlg-foot"><button type="button" class="btn" id="mGo">このまま完了にする</button><button type="button" class="btn primary" id="mBack">戻って書く</button></div>`, (f, d) => {
      $('#mGo', f).onclick = () => { resolve(true); d.close(); }; $('#mBack', f).onclick = () => { resolve(false); d.close(); };
      d.oncancel = () => resolve(false); // Escキー。closeの合図は遅れて届くことがあるので使わない
    });
  });
}

// まだ何も無いときの初期値（前の段階から写す）
function initialContent(stage) {
  const st = (n) => S.detail.stages[n - 1].current;
  const draft = st(3) ? st(3).content : {};
  if (stage === 5 && st(3)) return { ...draft };
  const old = S.detail.prev_draft || {}; // 前の期の原案から、利用者の情報だけ写す
  if (stage === 3) return { birth: old.birth || '', diagnosis: old.diagnosis || '', address: old.address || '', phone: old.phone || '', long_years: '1', short_months: '3', wish_self: st(2) && st(2).kind === 'system' ? st(2).content.wish || '' : '' };
  if (stage === 4) return { sabikan: draft.sabikan || '', p0: '本人', p1: draft.sabikan || '', body: MINUTES_TEMPLATE };
  if (stage === 1 && S.detail.prev_plan) {
    const p = S.detail.prev_plan; const c = { sabikan: p.sabikan || '', planner: p.sabikan || '', long_years: p.long_years || '', long_goal: p.long_goal || '', short_months: p.short_months || '', short_goal: p.short_goal || '' };
    PLAN_ROWS.forEach((_, i) => { c[`h${i}`] = rowName(p, i); c[`m${i}_goal`] = p[`r${i}_goal`] || ''; c[`m${i}_self`] = p[`r${i}_self`] || ''; });
    return c;
  }
  return {};
}

// ── 画面の切り替え（アドレスの # の後ろで決める） ─────────────
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const at = (n) => `#/${n}/${S.cycleId}-${S.stage}`;
async function loadState() {
  const st = await api('/api/state');
  S.clients = st.clients; S.today = st.today; S.office = st.office_name || '';
  $('#todayLabel').textContent = jp(st.today);
}
async function refresh() { await route(); }

let turn = 0;
async function route() {
  const mine = ++turn; clearInterval(S.watch); S.watch = null; S.dirty = false; S.dateOk = true;
  const [, page = 'home', a = '', b = ''] = location.hash.split('/');
  const pair = a.match(/^(\d+)-([1-5])$/);
  try {
    await loadState(); if (mine !== turn) return;
    if ((page === 'doc' || page === 'edit') && pair) {
      const det = await api(`/api/cycles/${pair[1]}`); if (mine !== turn) return;
      S.detail = det; S.cycleId = +pair[1]; S.stage = +pair[2]; S.clientId = det.cycle.client_id;
      drawNav(`list${S.stage}`); (page === 'doc' ? renderDetail : renderEdit)();
    } else if ((page === 'list' || page === 'new') && /^[1-5]$/.test(a)) {
      S.stage = +a; drawNav(`list${a}`);
      if (page === 'new') renderNew(); else { const r = await api(`/api/documents?stage=${a}`); if (mine !== turn) return; S.docs = r.documents; renderList(); }
    } else if (page === 'client' && S.clients.some((c) => c.id === +a)) {
      const cl = S.clients.find((c) => c.id === +a); S.clientId = cl.id; S.stage = null;
      S.cycleId = cl.cycles.some((y) => y.id === +b) ? +b : (cl.cycles.length ? cl.cycles[cl.cycles.length - 1].id : null);
      const det = S.cycleId ? await api(`/api/cycles/${S.cycleId}`) : null; if (mine !== turn) return;
      S.detail = det; drawNav('clients'); renderClient(cl);
    } else if (page === 'clients') { drawNav('clients'); renderClients(); } else if (page === 'pads') {
      const r = await api('/api/pads'); if (mine !== turn) return; drawNav('pads'); renderPads(r.pads);
    } else if (page === 'settings') { drawNav('settings'); renderSettings(); } else { drawNav(page === 'notices' ? 'notices' : 'home'); renderHome(); }
  } catch (e) { if (mine === turn) showMsg('読み込めませんでした', e.message); }
}
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#print=')) { location.reload(); return; } window.scrollTo(0, 0); route(); });
// 書きかけのまま別の画面へ移ろうとしたら確かめる
document.addEventListener('click', (e) => { const l = e.target.closest('a[href^="#/"]'); if (l && S.dirty && !confirm('保存していない内容があります。保存せずに移りますか？')) e.preventDefault(); }, true);
window.addEventListener('beforeunload', (e) => { if (S.dirty) e.preventDefault(); });

// ── 左のメニュー ───────────────────────────────
const IC = {
  monitor: '<rect x="2" y="3" width="20" height="14" rx="1.5"/><path d="M8 21h8M12 17v4"/>', cal: '<rect x="3" y="5" width="18" height="16" rx="1"/><path d="M3 10h18M8 2v5M16 2v5M8 14h2M14 14h2M8 18h2M14 18h2"/>',
  edit: '<path d="M12 4H4v16h16v-8"/><path d="M18 2.5l3.5 3.5L12 15.500l-4.500 1 1-4.500z"/>', chat: '<path d="M2 4h13v9H7l-5 4z"/><path d="M18 9h4v11l-4-3h-7v-1"/>', warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
  bars: '<path d="M3 6h18M3 12h18M3 18h18"/>', users: '<circle cx="9" cy="8" r="4"/><path d="M1.500 21c0-5 3-7 7.500-7s7.500 2 7.500 7M16 4.500a4 4 0 010 7M18.500 14.500c2.500.8 4 3 4 6.500"/>', file: '<path d="M5 2h9l5 5v15H5z"/><path d="M14 2v5h5"/>',
  bell: '<path d="M5 17V11a7 7 0 0114 0v6l2 2H3zM10 22h4"/>', pad: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 14c2-5 3-5 3-2s1 2 2 0 2 0 3 1M8 18h8"/>', gear: '<circle cx="12" cy="12" r="3.500"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.800 2.800M16.200 16.200L19 19M5 19l2.800-2.800M16.200 7.800L19 5"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;
// [印, 表示, 移る先（無いものは試験版に中身が無い）, 選んだ印]
const NAV = [['monitor', 'ダッシュボード', '#/home', 'home'], ['cal', '日報'], ['edit', '支援記録'], ['chat', 'その他レポート'], ['warn', '苦情など'], ['bars', '実績記録', null, null, 1], ['cal', '通所予定', null, null, 1], ['users', '利用者', '#/clients', 'clients'],
  ['bars', '各種書類', 'group'], ['bell', 'お知らせ', '#/notices', 'notices'], ['pad', 'iPad署名アプリ', '#/pads', 'pads'], ['gear', '設定', '#/settings', 'settings']];
const SUB = [['インテークシート'], ['フェイスシート'], ['アセスメントシート', 2], ['個別支援計画書原案', 3], ['個別支援会議', 4], ['個別支援計画書', 5], ['モニタリング', 1], ['就労定着支援計画書'], ['就労定着支援レポート'], ['就労定着支援作業記録']];
function drawNav(on) {
  const isDoc = /^list/.test(on); if (isDoc) S.navOpen = true;
  const off = (ic, t, arrow) => `<span class="nv off" title="この試験版には入っていません">${icon(ic)}${t}${arrow ? '<i>‹</i>' : ''}</span>`;
  $('#nav').innerHTML = NAV.map(([ic, t, href, key, arrow]) => {
    if (href === 'group') {
      return `<button type="button" class="nv ${isDoc ? 'on' : ''}" id="navGroup" aria-expanded="${S.navOpen}">${icon(ic)}${t}<i>‹</i></button><div class="sub" ${S.navOpen ? '' : 'hidden'}>${SUB.map(([n, st]) => (st ? `<a class="nv ${on === `list${st}` ? 'cur' : ''}" href="#/list/${st}">${icon('file')}${n}</a>` : off('file', n))).join('')}</div>`;
    }
    return href ? `<a class="nv ${on === key ? 'on' : ''}" href="${href}">${icon(ic)}${t}</a>` : off(ic, t, arrow);
  }).join('');
  $('#navGroup').onclick = () => { S.navOpen = !S.navOpen; drawNav(on); };
  $('#side').classList.remove('open'); $('#menuBtn').setAttribute('aria-expanded', 'false');
}
$('#menuBtn').onclick = () => { const o = $('#side').classList.toggle('open'); $('#menuBtn').setAttribute('aria-expanded', String(o)); };
// 今いるメニューをもう一度押したら、新しくする
$('#nav').addEventListener('click', (e) => { const l = e.target.closest('a'); if (l && l.getAttribute('href') === location.hash && !e.defaultPrevented) route(); });

const page = (title, html, cls = '') => { $('#main').innerHTML = `<h1 class="title">${title}</h1><div class="cardbox ${cls}">${html}</div>`; };
const badge = (st) => (st === 'done' ? '<span class="badge done">完了</span>' : '<span class="badge draft">作成中</span>');
const kanaKey = (t) => String(t || '').normalize('NFKC').replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 96)).replace(/\s/g, '').toLowerCase();

// ── ダッシュボード・お知らせ（更新の時期・期間の空白など、全員分） ──
function renderHome() {
  const items = [];
  S.clients.forEach((c) => c.cycles.forEach((y) => (y.notices || []).forEach((n) => items.push({ c, y, n }))));
  items.sort((a, b) => (a.n.level === 'ng' ? 0 : 1) - (b.n.level === 'ng' ? 0 : 1));
  page(location.hash.startsWith('#/notices') ? 'お知らせ' : 'ダッシュボード', `<div class="pad"><h3>お知らせ</h3><p class="small">計画の更新時期、期間の空白、確定の遅れを、全員分まとめて表示しています。</p>
  ${items.length ? `<ul class="nlist">${items.map((x) => `<li class="go ${x.n.level}"><a href="#/client/${x.c.id}/${x.y.id}"><b>${esc(x.c.name)}</b>　${esc(x.n.text)}</a></li>`).join('')}</ul>` : '<p class="note">お知らせはありません。</p>'}</div>`);
}

// ── 書類の種類ごとの一覧 ─────────────────────────
function renderList() {
  const f = S.filter; const a = S.stage === 2;
  const mark = (k) => (a ? `<button type="button" class="sort" data-sort="${k}" aria-label="並べ替え">${f.sort === k ? (f.up ? '△' : '▼') : '▽'}</button>` : '');
  page(`${DOCS[S.stage].name} 一覧`, `<form class="search" id="search">
    <div><label for="fSt">ステータス</label><select id="fSt"><option value="">-</option><option value="draft">作成中</option><option value="done">完了</option></select></div>
    <div class="w"><label for="fCl">利用者</label><select id="fCl"><option value="">-</option>${S.clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
    <div class="w"><label for="fKana">利用者（カナ検索）</label><input type="text" id="fKana"></div>
    <button class="btn info">検索</button></form>
  <div class="create"><a class="btn primary" href="#/new/${S.stage}">作成</a></div>
  <div class="tblwrap"><table class="list"><thead><tr><th>ID</th><th>ステータス</th>${a ? `<th>実施日${mark('doc_date')}</th>` : ''}<th>氏名${mark('kana')}</th><th>支援設定</th><th>ファイル</th><th>作成日</th><th>その他</th></tr></thead><tbody id="rows"></tbody></table></div>`);
  $('#fSt').value = f.st; $('#fCl').value = f.cl; if ($('#fCl').value !== f.cl) { f.cl = ''; $('#fCl').value = ''; } $('#fKana').value = f.kana;
  $('#search').onsubmit = (e) => { e.preventDefault(); f.st = $('#fSt').value; f.cl = $('#fCl').value; f.kana = $('#fKana').value; drawRows(); };
  $$('.sort').forEach((b) => { b.onclick = () => { f.up = f.sort === b.dataset.sort ? !f.up : true; f.sort = b.dataset.sort; renderList(); }; });
  drawRows();
}
function drawRows() {
  const f = S.filter; const a = S.stage === 2; const k = kanaKey(f.kana);
  const rows = S.docs.filter((d) => (!f.st || d.status === f.st) && (!f.cl || d.client_id === +f.cl) && (!k || kanaKey(d.kana).includes(k)));
  if (a && f.sort) rows.sort((x, y) => (x[f.sort] < y[f.sort] ? -1 : x[f.sort] > y[f.sort] ? 1 : 0) * (f.up ? 1 : -1));
  const full = (d) => { const [y, m, dd] = d.slice(0, 10).split('-'); return `${y}年${m}月${dd}日`; };
  $('#rows').innerHTML = rows.map((d) => {
    const to = `${d.cycle_id}-${S.stage}`;
    return `<tr data-to="${to}"><td>${d.id}</td><td>${badge(d.status)}${d.needs_sign && d.status === 'done' && d.signed < 2 ? ` <span class="badge ng">署名待ち ${d.signed}/2</span>` : ''}</td>${a ? `<td>${full(d.doc_date)}</td>` : ''}
    <td><a class="plain" href="#/doc/${to}">${esc(d.client_name)}</a></td><td>移行支援:${esc(d.cycle_label)}</td><td>${d.files ? `<a class="badge done" href="/api/files/${d.file_id}" target="_blank" rel="noopener">ファイル(${d.files})</a>` : ''}</td><td>${full(d.created_at)}</td>
    <td class="more"><button type="button" class="dots" aria-label="その他の操作">⋮</button><div class="menu" hidden><a href="#/doc/${to}">詳細</a>${d.status === 'draft' ? `<a href="#/edit/${to}">編集</a>` : ''}<button type="button" data-print="${to}">印刷用表示</button></div></td></tr>`;
  }).join('') || `<tr><td colspan="${a ? 8 : 7}" class="none">該当する書類はありません。</td></tr>`;
  $$('#rows tr[data-to]').forEach((tr) => { tr.onclick = (e) => { if (!e.target.closest('a,button,.menu')) go(`#/doc/${tr.dataset.to}`); }; });
  $$('.dots').forEach((b) => { b.onclick = () => { const m = b.nextElementSibling; const open = m.hidden; $$('.menu').forEach((x) => { x.hidden = true; }); m.hidden = !open; }; });
  $$('[data-print]').forEach((b) => { b.onclick = () => openPrint(b.dataset.print); });
}
document.addEventListener('click', (e) => { if (!e.target.closest('.more')) $$('.menu').forEach((x) => { x.hidden = true; }); });
const openPrint = (to) => window.open(`${location.pathname}#print=${to}`, '_blank');

// ── 編集画面の上の3つの欄 ─────────────────────────
const topFields = (st, cl, cy) => `<div class="topf"><div><label for="stSel"><em>*</em> ステータス</label>${st}</div><div class="w"><label for="clSel"><em>*</em> 利用者</label>${cl}</div><div class="w"><label for="cySel"><em>*</em> 支援設定</label>${cy}</div></div>`;
const stSelect = (v, dis) => `<select id="stSel" ${dis ? 'disabled' : ''}><option value="draft" ${v === 'draft' ? 'selected' : ''}>作成中</option><option value="done" ${v === 'done' ? 'selected' : ''}>完了</option></select>`;
// 「作成」：利用者と支援設定（期）を選ぶと、書類の欄が出る
function renderNew() {
  const d = DOCS[S.stage];
  page(`${d.name} 作成`, `<div class="band">${d.band || d.name}</div><div class="pad">${topFields(stSelect('draft', true), `<select id="clSel"><option value="">選んでください</option>${S.clients.map((c) => `<option value="${c.id}">${esc(c.name)}${c.kana ? `（${esc(c.kana)}）` : ''}</option>`).join('')}</select>`, '<select id="cySel" disabled><option value="">先に利用者を選んでください</option></select>')}
  <p class="note" id="newNote">利用者と支援設定（期）を選ぶと、書類の欄が出ます。</p></div>`, 'flush');
  $('#clSel').onchange = async () => {
    const c = S.clients.find((x) => x.id === +$('#clSel').value); const y = $('#cySel'); y.disabled = !c;
    if (!c) { y.innerHTML = '<option value="">先に利用者を選んでください</option>'; return; }
    const have = (await api(`/api/documents?stage=${S.stage}`)).documents.map((x) => x.cycle_id);
    y.innerHTML = `<option value="">選んでください</option>${[...c.cycles].reverse().map((p) => { const why = have.includes(p.id) ? '（登録済み）' : S.stage === 1 && p.no_prev_monitoring ? '（初回のため不要）' : ''; return `<option value="${p.id}" ${why ? 'disabled' : ''}>移行支援:${esc(p.label)}${why}</option>`; }).join('')}`;
    $('#newNote').innerHTML = c.cycles.length ? '支援設定（期）を選ぶと、書類の欄が出ます。' : `この方には、まだ期がありません。<a href="#/client/${c.id}">利用者の画面</a>で「期を追加」を押してください。`;
  };
  $('#cySel').onchange = () => { const v = $('#cySel').value; if (v) { history.replaceState(null, '', `#/edit/${v}-${S.stage}`); route(); } };
}

function stageContent(ro) {
  const s = S.detail.stages[S.stage - 1]; const cur = s.current;
  const c = { ...(cur ? cur.content : initialContent(S.stage)), _date: cur ? cur.doc_date : '' };
  if (!ro && (S.stage === 3 || S.stage === 5)) { if (c.use_start === undefined) c.use_start = S.detail.cycle.client_start || ''; c.age = ageAt(c.birth, c._date); }
  return c;
}
const flowLink = () => `<a href="#/client/${S.clientId}/${S.cycleId}">この期の書類の流れ（①〜⑤）を見る</a>`;

// ── 編集 ────────────────────────────────────
function renderEdit() {
  const s = S.detail.stages[S.stage - 1]; const cur = s.current; const cy = S.detail.cycle; const d = DOCS[S.stage];
  if (s.skipped || (cur && cur.status === 'done')) { history.replaceState(null, '', at('doc')); renderDetail(); return; }
  const cl = S.clients.find((x) => x.id === cy.client_id) || {};
  page(`${d.name} ${cur ? '編集' : '作成'}`, `<div class="band">${d.band || d.name}</div><div class="pad">
  ${topFields(stSelect('draft'), `<select id="clSel" disabled><option>${esc(cy.client_name)}${cl.kana ? `（${esc(cl.kana)}）` : ''}</option></select>`, `<select id="cySel" disabled><option>移行支援:${esc(cy.label)}</option></select>`)}
  ${s.blocked_reason ? `<p class="note warn">${esc(s.blocked_reason)}（作成中の保存はできますが、「完了」にはできません）</p>` : ''}
  <div class="frm paper edit" id="frm">${FORMS[S.stage](stageContent(false), false)}</div>
  <p class="small">${esc(s.date_label)}は、前後の書類の日付と順番が合っているか自動で確かめます。完了にすると画面からは書き直せません。　${flowLink()}</p>
  <div class="bar end"><a class="btn" href="${cur ? at('doc') : `#/list/${S.stage}`}">戻る</a><button type="button" class="btn primary" id="saveBtn"></button></div></div>`, 'flush');
  const btn = () => { $('#saveBtn').textContent = $('#stSel').value === 'done' ? '完了として登録' : '作成中で保存'; };
  btn(); $('#stSel').onchange = btn; $('#saveBtn').onclick = () => save($('#stSel').value);
  $$('#frm textarea').forEach((t) => { if (!t.classList.contains('rh')) t.style.height = `${Math.max(t.offsetHeight, t.scrollHeight + 4)}px`; });
  $('#frm').addEventListener('input', () => { S.dirty = true; });
  const dateEl = $('#docDate'); dateEl.onchange = () => precheck(dateEl, {}, true);
  const bd = $('[data-k="birth"]');
  if (bd) { const upd = () => { $('[data-k="age"]').value = ageAt(bd.value, dateEl.value); }; bd.addEventListener('change', upd); dateEl.addEventListener('change', upd); }
  const tpl = $('#tplBtn'); if (tpl) tpl.onclick = () => { const b = $('[data-k="body"]'); if (!b.value.trim() || confirm('今の議事録の内容をテンプレートで置き換えますか？')) { b.value = MINUTES_TEMPLATE; S.dirty = true; } };
}

// ── 詳細 ────────────────────────────────────
const infoRow = (st) => `<div class="hinfo"><div><b>ステータス</b><p>${st}</p></div><div><b>氏名</b><p><a class="plain" href="#/client/${S.clientId}/${S.cycleId}">${esc(S.detail.cycle.client_name)}</a></p></div><div><b>支援設定</b><p class="mut">移行支援:${esc(S.detail.cycle.label)}</p></div></div>`;
function renderDetail() {
  const s = S.detail.stages[S.stage - 1]; const cur = s.current; const d = DOCS[S.stage]; const title = d.detail || `${d.name} 詳細`;
  if (!cur) {
    page(title, `<div class="acts">${s.skipped ? '' : `<a class="btn primary" href="${at('edit')}">作成</a>`}</div>${infoRow('<span class="badge none">未登録</span>')}<div class="pad"><p class="note">${s.skipped ? 'この期は「前回の計画なし（初回）」として作られているため、モニタリングは登録しません。アセスメントシートから始めてください。' : 'この書類は、まだ登録されていません。'}</p><p>${flowLink()}</p></div>`);
    return;
  }
  const done = cur.status === 'done'; const waiting = done && s.needs_sign && cur.kind === 'system' && s.signed_roles.length < 2;
  let st = badge(cur.status); if (cur.kind === 'handwritten') st += ' <span class="badge paperb">手書きPDF</span>';
  if (done && s.needs_sign) st += waiting ? ` <span class="badge ng">署名待ち ${s.signed_roles.length}/2</span>` : ' <span class="small">署名：済み</span>';
  let h = `<div class="acts"><button class="btn gray" id="printBtn">印刷用表示</button>${done ? '' : `<a class="btn primary" href="${at('edit')}">編集</a>`}<button class="btn ${done ? 'primary' : 'warn'}" id="replaceBtn">手書きPDFで差し替え</button>${waiting ? '<button class="btn info" id="signBtn">📱 スマホで署名</button>' : ''}${S.stage === 5 && s.complete ? '<button class="btn info" id="delivBtn">渡した記録を付ける</button>' : ''}</div>${infoRow(st)}<div class="pad">
  <p class="stamp no-print">登録日時（この端末の時計）：<b>${ts(cur.recorded_at)}</b>　第${cur.seq}版　${cur.kind === 'handwritten' ? '手書きPDF' : '画面入力'}　　${flowLink()}</p>`;
  if (!done && s.blocked_reason) h += `<p class="note warn no-print">${esc(s.blocked_reason)}（作成中の保存はできますが、「完了」にはできません）</p>`;
  if (cur.kind === 'handwritten') {
    h += `<div class="note">この版は<strong>手書きPDF</strong>です。<a href="/api/files/${cur.id}" target="_blank" rel="noopener">${esc(cur.file_name)} を開く</a><br>
    ${esc(s.date_label)}（紙に書いた日付）：<b>${jp(cur.doc_date)}</b>　／　アップロード日時：<b>${ts(cur.recorded_at)}</b>
    ${s.needs_sign ? `<br>紙の署名日　本人：<b>${jp(cur.paper_sign_honnin)}</b>　サービス管理責任者：<b>${jp(cur.paper_sign_sabikan)}</b>` : ''}<br>差し替えの理由：${esc(cur.reason)}</div>
    <p class="small no-print">下は、差し替える前に画面で入力されていた内容（参考）です。正しい内容はPDFを見てください。</p>`;
  }
  const content = stageContent(true);
  if (S.stage === 5 && cur.kind === 'system') {
    const base = S.detail.stages[2].current;
    if (base && base.kind === 'handwritten') h += '<p class="note no-print">原案は手書きPDFに差し替えられています。確定した計画書と内容が合っているか、PDFと見比べてください。</p>';
    else if (base) { const df = planDiff(base.content, content); if (df.length) h += `<p class="note no-print">原案から変わった項目：${esc(df.join('、'))}。会議の議事録に、変えた理由が書かれているか確かめてください。</p>`; }
  }
  h += `<div class="frm paper" id="frm">${FORMS[S.stage](content, true)}</div>`;
  if (s.needs_sign && done && cur.kind === 'system') {
    h += '<div class="sigblock"><h4>署名</h4><div class="sigs">';
    Object.entries(S.detail.roles).forEach(([role, label]) => {
      const sg = cur.signatures.find((x) => x.role === role);
      h += sg ? `<div class="sig"><img data-api-src="/api/signatures/${sg.id}.png" alt="${esc(label)}の署名"><b>${esc(label)}</b>　${esc(sg.signer_name)}<br><span class="small">署名日 ${jp(sg.sign_date)}／署名日時 ${ts(sg.signed_at)}</span>${sg.statement ? `<div class="stmt">${esc(sg.statement).replace(/\n/g, '<br>')}</div>` : ''}</div>`
        : `<div class="sig wait"><b>${esc(label)}</b><br>まだ署名がありません</div>`;
    });
    h += `</div>${waiting ? '<p class="small no-print">「スマホで署名」か、iPadの署名アプリで署名できます。署名が入ると、この画面にも自動で出ます。</p>' : ''}</div>`;
  }
  if (S.stage === 5 && s.complete) {
    const dl = s.deliveries || [];
    h += `<div class="deliv"><h4>計画書を渡した記録</h4>${dl.length ? `<div class="tblwrap"><table class="grid"><tr><th>渡した相手</th><th>日付</th><th>方法</th><th>名前</th><th>備考</th><th>登録日時</th></tr>
    ${dl.map((x) => `<tr><td>${esc(x.recipient_label)}</td><td>${jp(x.delivered_on)}</td><td>${esc(x.method)}</td><td>${esc(x.to_name)}</td><td>${esc(x.note)}</td><td>${ts(x.recorded_at)}</td></tr>`).join('')}</table></div>` : '<p class="small">まだ記録がありません。</p>'}</div>`;
  }
  if (done) h += '<p class="small no-print">完了した書類は画面から書き換えられません。内容を直すときは、紙に手書きしたものをPDFにして「手書きPDFで差し替え」から出し直します（元の版は履歴に残ります）。</p>';
  h += `<details class="no-print" ${s.versions.length > 1 ? 'open' : ''}><summary>版の履歴（${s.versions.length}件・消えません）</summary><div class="tblwrap"><table class="grid">
    <tr><th>版</th><th>種類</th><th>状態</th><th>${esc(s.date_label)}</th><th>登録・アップロード日時</th><th>署名</th><th>理由・ファイル</th></tr>
    ${s.versions.map((v) => `<tr><td>第${v.seq}版${v.id === cur.id ? '（現在）' : ''}</td><td>${v.kind === 'handwritten' ? '手書きPDF' : '画面入力'}</td><td>${v.status === 'done' ? '完了' : '作成中'}</td><td>${jp(v.doc_date)}</td><td>${ts(v.recorded_at)}</td>
      <td class="small">${v.kind === 'handwritten' ? (v.paper_sign_honnin ? `紙：本人 ${v.paper_sign_honnin}／サビ管 ${v.paper_sign_sabikan}` : '') : v.signatures.map((x) => `${x.role_label} ${x.sign_date}`).join('／')}</td>
      <td class="small">${esc(v.reason)} ${v.file_name ? `<a href="/api/files/${v.id}" target="_blank" rel="noopener">${esc(v.file_name)}</a>` : ''}</td></tr>`).join('')}</table></div></details>`;
  if (S.print) h += `<p class="pfoot">システム登録日時 ${ts(cur.recorded_at)}（第${cur.seq}版・${cur.kind === 'handwritten' ? '手書きPDF' : '画面入力'}）</p>`;
  page(title, `${h}</div>`);
  $('#printBtn').onclick = () => openPrint(`${S.cycleId}-${S.stage}`);
  $('#replaceBtn').onclick = replaceDialog;
  if ($('#signBtn')) $('#signBtn').onclick = signDialog;
  if ($('#delivBtn')) $('#delivBtn').onclick = deliveryDialog;
  // スマホやiPadで署名されたら、この画面にも出す
  if (waiting && !S.print) {
    const mine = turn; const n = s.signed_roles.length;
    S.watch = setInterval(async () => {
      if (document.hidden || $('dialog[open]')) return;
      try { const det = await api(`/api/cycles/${S.cycleId}`); if (mine === turn && !$('dialog[open]') && det.stages[S.stage - 1].signed_roles.length !== n) route(); } catch (e) { /* 次の回に確かめる */ }
    }, 5000);
  }
}

// ── 利用者 ───────────────────────────────────
function renderClients() {
  page('利用者 一覧', `<div class="create top"><button class="btn primary" id="addClient">＋ 利用者を追加</button></div><div class="tblwrap"><table class="list"><thead><tr><th>ID</th><th>氏名</th><th>フリガナ</th><th>利用開始日</th><th>いちばん新しい期</th><th>①〜⑤の進み</th></tr></thead><tbody>
  ${S.clients.map((c) => { const y = c.cycles[c.cycles.length - 1]; return `<tr data-id="${c.id}"><td>${c.id}</td><td><a class="plain" href="#/client/${c.id}">${esc(c.name)}</a></td><td>${esc(c.kana)}</td><td>${jp(c.start_date)}</td><td>${y ? `移行支援:${esc(y.label)}` : '（まだありません）'}</td><td>${y ? y.progress.map((p, i) => `<span class="pg ${p ? 'ok' : ''}" title="${p ? '完了' : 'まだ'}">${MARK[i]}</span>`).join('') : ''}</td></tr>`; }).join('') || '<tr><td colspan="6" class="none">利用者がいません。</td></tr>'}</tbody></table></div>`);
  $('#addClient').onclick = addClientDialog;
  $$('tr[data-id]').forEach((tr) => { tr.onclick = (e) => { if (!e.target.closest('a')) go(`#/client/${tr.dataset.id}`); }; });
}
function stepCard(s) {
  const cur = s.current; let b = '<span class="badge none">未登録</span>'; let dt = '―'; let meta = '';
  if (s.skipped) b = '<span class="badge none">前回計画なし</span>';
  else if (cur) {
    b = badge(cur.status); if (cur.kind === 'handwritten') b += ' <span class="badge paperb">手書きPDF</span>';
    dt = jp(cur.doc_date);
    if (s.needs_sign && cur.status === 'done') meta += s.signed_roles.length === 2 ? '署名：済み<br>' : `<span class="badge ng">署名待ち ${s.signed_roles.length}/2</span><br>`;
    meta += `登録 ${ts(cur.recorded_at)}`;
  }
  return `<a class="step ${s.skipped ? 'skip' : ''}" href="#/${cur || s.skipped ? 'doc' : 'edit'}/${S.cycleId}-${s.stage}"><span class="nm">${MARK[s.stage - 1]} ${DOCS[s.stage].menu || DOCS[s.stage].name}</span><span>${b}</span><span class="no">${esc(s.date_label)}</span><span class="dt">${dt}</span><span class="meta">${meta}</span></a>`;
}
function renderClient(cl) {
  let h = `<div class="tabs">${cl.cycles.map((y) => `<a class="tab ${y.id === S.cycleId ? 'on' : ''}" href="#/client/${cl.id}/${y.id}">移行支援:${esc(y.label)}</a>`).join('')}<button class="btn sm" id="addCycle">＋ 期を追加</button></div>`;
  if (!S.detail) h += '<p class="note">「＋ 期を追加」から、計画の期を作ってください。</p>';
  else {
    const cy = S.detail.cycle;
    h += `<p class="period">実施期間：${jp(cy.period_start)} ～ ${jp(cy.period_end)}　／　日付は ①→⑤ の順に進みます（同じ日は可、さかのぼりは不可）</p>
    ${(S.detail.notices || []).length ? `<ul class="nlist">${S.detail.notices.map((n) => `<li class="${n.level}">${esc(n.text)}</li>`).join('')}</ul>` : ''}
    <div class="flow">${S.detail.stages.map(stepCard).join('')}</div>
    <details class="log"><summary>記録簿（この端末のタイムスタンプ・変更不可）</summary><div class="bar"><button class="btn sm" id="verifyBtn">記録簿に書き換えが無いか確かめる</button><span id="verifyOut" class="small"></span></div>
    <div class="tblwrap"><table class="grid"><tr><th style="width:170px">日時（この端末）</th><th style="width:210px">できごと</th><th>内容</th></tr>
    ${S.detail.audit.map((a) => `<tr><td>${ts(a.at)}</td><td>${esc(ACTION[a.action] || a.action)}</td><td class="small">${esc(auditText(a))}</td></tr>`).join('')}</table></div></details>`;
  }
  page(`${esc(cl.name)} 様`, `<div class="pad">${h}</div>`);
  $('#addCycle').onclick = addCycleDialog;
  if ($('#verifyBtn')) $('#verifyBtn').onclick = async () => { const r = await api('/api/audit/verify'); $('#verifyOut').textContent = r.ok ? `書き換えは見つかりませんでした（${r.count}件を照合）` : `記録 ${r.broken_at} 番で不一致が見つかりました`; };
}

// ── iPadの署名アプリをつなぐ ───────────────────────
function renderPads(pads) {
  page('iPad署名アプリ', `<div class="pad"><p>iPadに、署名を待っている方の名前が並びます。名前を選んで署名すると、このシステムの書類に入ります。</p>
  <ol><li>下の「iPadをつなぐ」を押します。</li><li>iPadのカメラでQRコードを読みます。iPadは、このPCと同じWi-Fiにつなぎます。<b>署名の間は、このPCの画面を開いたままにしてください。</b></li><li>Safariの共有ボタンから「ホーム画面に追加」を選ぶと、次からはアプリのように開けます。</li></ol>
  <p class="note warn">つないだiPadでは、署名を待っている方の名前が全員分見えます。職員が管理し、使わないときは画面を閉じてください。なくしたときは「つなぎを切る」を押します。</p>
  <div class="bar"><button class="btn primary" id="padAdd">iPadをつなぐ</button></div>
  ${pads.length ? `<div class="tblwrap"><table class="grid"><tr><th>つないだ日時</th><th>最後に使われた日時</th><th></th></tr>${pads.map((p) => `<tr><td>${ts(p.created_at)}</td><td>${p.last_seen ? ts(p.last_seen) : '（起動してからは、まだ）'}</td><td><button class="btn sm" data-cut="${p.id}">つなぎを切る</button></td></tr>`).join('')}</table></div>` : '<p class="small">つないでいるiPadはありません。</p>'}</div>`);
  $('#padAdd').onclick = padDialog;
  $$('[data-cut]').forEach((b) => { b.onclick = async () => { if (!confirm('このiPadでは署名できなくなります。つなぎを切りますか？')) return; try { await post('/api/pads/revoke', { id: +b.dataset.cut }); route(); } catch (e) { handleError(e); } }; });
}
async function padDialog() {
  let r; try { r = await post('/api/pads', {}); } catch (e) { handleError(e); return; }
  openForm(`<h2>iPadをつなぐ</h2><p>iPadのカメラで、このQRコードを読んでください。</p><div class="qr">${r.qr ? '<canvas id="qrCv"></canvas>' : ''}<div style="flex:1;min-width:220px"><div class="url">${esc(r.url)}</div>
  <p class="small">このURLを知っている人は、署名を待っている方の名前を見られます。ほかの人に渡さないでください。</p><p><a href="${esc(r.local_url)}" target="_blank" rel="noopener">このPCで署名アプリを開く（試すとき）</a></p></div></div>
  <div class="dlg-foot"><button type="button" class="btn primary" id="pClose">閉じる</button></div>`, (f, d) => { drawQr(r.qr, f); $('#pClose', f).onclick = () => { d.close(); route(); }; });
}

// ── 設定 ────────────────────────────────────
function renderSettings() {
  page('設定', `<div class="pad"><form id="setF"><label for="office">事業所名（書類の右上に出ます）</label><input type="text" id="office" maxlength="60" value="${esc(S.office)}"><div class="bar"><button class="btn primary">保存</button><span id="setOut" class="small"></span></div></form></div>`);
  $('#setF').onsubmit = async (e) => { e.preventDefault(); try { await post('/api/settings', { office_name: $('#office').value }); await loadState(); $('#setOut').textContent = '保存しました。'; } catch (er) { handleError(er); } };
}

const ACTION = { 'client.create': '利用者を追加', 'cycle.create': '期を追加', 'version.save': '書類を登録', 'version.replace': '手書きPDFで差し替え',
  'sign_request.create': '署名用URLを発行', 'signature.create': '署名を登録', 'delivery.create': '計画書を渡した記録', 'version.save.rejected': '登録を拒否（日付）', 'version.replace.rejected': '差し替えを拒否（日付）', 'signature.rejected': '署名を拒否（日付）', 'pad.create': 'iPadをつないだ', 'pad.revoke': 'iPadのつなぎを切った' };
const RECIPIENTS = { honnin: '本人', soudan: '相談支援事業者' };
function auditText(a) {
  let d = {}; try { d = JSON.parse(a.detail); } catch (e) { /* そのまま */ }
  const p = [];
  if (d.stage) p.push(`${MARK[d.stage - 1]}`);
  if (d.seq) p.push(`第${d.seq}版`);
  if (d.status) p.push(d.status === 'done' ? '完了' : '作成中');
  if (d.doc_date) p.push(`日付 ${d.doc_date}`);
  if (d.role) p.push(`${S.detail.roles[d.role]}（${d.signer_name || ''}）署名日 ${d.sign_date}`);
  if (d.statement) p.push(`確認した文：${d.statement.replace(/\n/g, ' ')}`);
  if (d.recipient) p.push(`${RECIPIENTS[d.recipient]}　${d.delivered_on}　${d.method}　${d.to_name || ''}　${d.note || ''}`);
  if (d.file_name) p.push(`ファイル ${d.file_name} / アップロード ${ts(d.uploaded_at)}`);
  if (d.paper_sign_honnin) p.push(`紙の署名日 本人 ${d.paper_sign_honnin}・サビ管 ${d.paper_sign_sabikan}`);
  if (d.reason) p.push(`理由：${d.reason}`);
  if (d.violations) p.push(d.violations.join(' '));
  if (d.label) p.push(d.label);
  return p.join('　');
}

// 日付を入れた時点でこの端末に照会し、順番が合わなければポップアップを出して保存を止める
async function precheck(dateEl, extra, popup) {
  dateEl.classList.remove('bad');
  if (!dateEl.value) { setSaveEnabled(true); return true; }
  try {
    const r = await post('/api/check', { cycle_id: S.cycleId, stage: S.stage, doc_date: dateEl.value, ...extra });
    if (r.violations.length) { dateEl.classList.add('bad'); setSaveEnabled(false); if (popup) showDateAlert(r.violations); return false; }
  } catch (e) { handleError(e); return false; }
  setSaveEnabled(true); return true;
}
function setSaveEnabled(ok) { S.dateOk = ok; const b = $('#saveBtn'); if (b) b.disabled = !ok; }

async function save(status) {
  const dateEl = $('#docDate');
  if (!dateEl.value) { dateEl.classList.add('bad'); showMsg('日付が入っていません', `${S.detail.stages[S.stage - 1].date_label}を入力してください。`); return; }
  const content = {}; $$('#frm [data-k]').forEach((e) => { content[e.dataset.k] = e.value; });
  if (status === 'done') { const miss = missingItems(S.stage, content); if (miss.length && !(await confirmMissing(miss))) return; }
  try {
    await post('/api/documents/save', { cycle_id: S.cycleId, stage: S.stage, status, doc_date: dateEl.value, content });
    S.dirty = false; go(at('doc'));
  } catch (e) {
    if (e.data && e.data.error === 'date_order') { dateEl.classList.add('bad'); setSaveEnabled(false); }
    handleError(e);
  }
}

// ── 手書きPDFで差し替え ──────────────────────────
function replaceDialog() {
  const s = S.detail.stages[S.stage - 1];
  const what = S.stage === 1 ? 'モニタリングを実施した日' : `紙に書いた「${s.date_label}」`;
  openForm(`<h2>手書きPDFで差し替え（${MARK[S.stage - 1]} ${esc(s.name)}）</h2>
  <p class="prompt">日付は、アップロードする今日の日付ではなく、<u>${esc(what)}</u>を入れてください。</p>
  <label>手書きした書類のPDF</label><input type="file" id="rFile" accept="application/pdf,.pdf">
  <label>${esc(s.date_label)}（${esc(what)}）</label><input type="date" id="rDate" max="${S.today}">
  <div id="rToday" class="note warn" hidden>今日の日付が入っています。アップロードした日ではなく、${esc(what)}で合っていますか？
    <label class="chk"><input type="checkbox" id="rTodayOk"> はい、紙に書かれた日付も今日です</label></div>
  ${s.needs_sign ? `<div class="frm"><div class="row"><div><label>紙に書かれた 本人の署名日</label><input type="date" id="rSignH" max="${S.today}"></div>
  <div><label>紙に書かれた サービス管理責任者の署名日</label><input type="date" id="rSignS" max="${S.today}"></div></div></div>` : ''}
  <label>差し替えの理由（どこを間違えたか）</label><textarea id="rReason" rows="2"></textarea>
  <p class="small">アップロードした日時はこの端末が自動で記録します。元の版は消えずに履歴に残ります。</p>
  <div class="dlg-foot"><button type="button" class="btn" id="rCancel">やめる</button><button type="button" class="btn primary" id="rGo">差し替えを登録</button></div>`, (f, d) => {
    const rDate = $('#rDate', f); const go = $('#rGo', f);
    const extra = () => (s.needs_sign ? { sign_honnin: $('#rSignH', f).value, sign_sabikan: $('#rSignS', f).value } : {});
    const check = async (el) => {
      $('#rToday', f).hidden = rDate.value !== S.today;
      $$('input[type=date]', f).forEach((x) => x.classList.remove('bad'));
      if (!rDate.value) return;
      try {
        const r = await post('/api/check', { cycle_id: S.cycleId, stage: S.stage, doc_date: rDate.value, ...extra() });
        go.disabled = r.violations.length > 0;
        if (r.violations.length) { el.classList.add('bad'); showDateAlert(r.violations); }
      } catch (e) { handleError(e); }
    };
    $$('input[type=date]', f).forEach((x) => { x.onchange = () => check(x); });
    $('#rCancel', f).onclick = () => d.close();
    go.onclick = async () => {
      const file = $('#rFile', f).files[0];
      if (!file) return showMsg('PDFが選ばれていません', '手書きした書類のPDFを選んでください。');
      if (file.size > 20 * 1024 * 1024) return showMsg('ファイルが大きすぎます', 'PDFは20MBまでです。スキャンの画質を下げて作り直してください。');
      if (!rDate.value) return showMsg('日付が入っていません', `${what}を入力してください。`);
      if (rDate.value === S.today && !$('#rTodayOk', f).checked) return showMsg('日付を確かめてください', `今日の日付が入っています。${what}で合っていれば、チェックを入れてください。`);
      const q = new URLSearchParams({ cycle_id: S.cycleId, stage: S.stage, doc_date: rDate.value, reason: $('#rReason', f).value, filename: file.name, ...extra() });
      try {
        await api(`/api/documents/replace?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
        d.close(); await refresh();
      } catch (e) { if (e.data && e.data.error === 'date_order') { rDate.classList.add('bad'); go.disabled = true; } handleError(e); }
    };
  });
}

// ── 計画書を渡した記録 ──────────────────────────
function deliveryDialog() {
  const has = (k) => S.detail.stages[4].deliveries.some((x) => x.recipient === k);
  const first = has('honnin') && !has('soudan') ? 'soudan' : 'honnin';
  openForm(`<h2>計画書を渡した記録</h2><p class="small">登録すると書き直せません。間違えたときは、正しい内容をもう1件足して、備考に書いてください。</p>
  <label>渡した相手</label><select id="vTo">${Object.entries(RECIPIENTS).map(([k, l]) => `<option value="${k}" ${k === first ? 'selected' : ''}>${l}</option>`).join('')}</select>
  <label>渡した日（該当なしのときは確かめた日）</label><input type="date" id="vDate" max="${S.today}">
  <label>方法</label><select id="vHow"></select>
  <label>受け取った人・事業者の名前</label><input type="text" id="vName">
  <label>備考</label><input type="text" id="vNote">
  <div class="dlg-foot"><button type="button" class="btn" id="vCancel">やめる</button><button type="button" class="btn primary" id="vGo">記録する</button></div>`, (f, d) => {
    const fill = () => {
      const so = $('#vTo', f).value === 'soudan';
      $('#vHow', f).innerHTML = ['手渡し', '郵送', '電子メールなど'].concat(so ? ['該当なし'] : []).map((x) => `<option>${x}</option>`).join('');
      $('#vName', f).value = so ? '' : S.detail.cycle.client_name;
    };
    fill(); $('#vTo', f).onchange = fill; $('#vCancel', f).onclick = () => d.close();
    $('#vGo', f).onclick = async () => {
      try {
        await post('/api/deliveries', { cycle_id: S.cycleId, recipient: $('#vTo', f).value, delivered_on: $('#vDate', f).value, method: $('#vHow', f).value, to_name: $('#vName', f).value, note: $('#vNote', f).value });
        d.close(); await refresh();
      } catch (e) { handleError(e); }
    };
  });
}

function drawQr(qr, f) {
  if (!qr) return;
  const cv = $('#qrCv', f); const n = qr.length; const px = Math.max(3, Math.floor(200 / n));
  cv.width = cv.height = n * px; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000';
  qr.forEach((row, y) => row.forEach((v, x) => { if (v) g.fillRect(x * px, y * px, px, px); }));
}
// ── スマホで署名 ──────────────────────────────
async function signDialog() {
  let r;
  try { r = await post('/api/sign-requests', { cycle_id: S.cycleId, stage: S.stage }); } catch (e) { return handleError(e); }
  openForm(`<h2>📱 スマホで署名</h2>
  <p>スマホ（事業所と同じWi-Fi）のカメラでQRコードを読むか、下のURLを開いて、本人とサービス管理責任者が順に指で署名します。<b>署名が終わるまで、この画面は開いたままにしてください。</b></p>
  <div class="qr">${r.qr ? '<canvas id="qrCv"></canvas>' : ''}<div style="flex:1;min-width:220px"><div class="url">${esc(r.url)}</div>
  <p class="small">有効期限：${ts(r.expires_at)} まで（30分）。署名日はこの端末の今日の日付で記録され、順番が合わないときは署名できません。</p>
  <p><a href="${esc(r.local_url)}" target="_blank" rel="noopener">このPCで署名ページを開く（タブレットやペン入力のとき）</a></p>
  <p id="signStat" class="note"></p></div></div>
  <div class="dlg-foot"><button type="button" class="btn primary" id="sClose">閉じる</button></div>`, (f, d) => {
    drawQr(r.qr, f);
    const stat = async () => {
      const det = await api(`/api/cycles/${S.cycleId}`); const st = det.stages[S.stage - 1];
      $('#signStat', f).textContent = `署名の状況：${Object.entries(det.roles).map(([k, l]) => `${l} ${st.signed_roles.includes(k) ? '済み' : '未'}`).join('　／　')}`;
      if (st.signed_roles.length === 2) { clearInterval(S.pollTimer); S.pollTimer = null; }
    };
    stat(); S.pollTimer = setInterval(stat, 3000);
    $('#sClose', f).onclick = () => { d.close(); refresh(); };
  });
}

// ── 利用者・期の追加 ────────────────────────────
const addClientDialog = () => openForm(`<h2>利用者を追加</h2>
  <label>氏名</label><input type="text" id="cName"><label>フリガナ</label><input type="text" id="cKana">
  <label>利用開始日</label><input type="date" id="cStart">
  <div class="dlg-foot"><button type="button" class="btn" id="cCancel">やめる</button><button type="button" class="btn primary" id="cGo">追加</button></div>`, (f, d) => {
  $('#cCancel', f).onclick = () => d.close();
  $('#cGo', f).onclick = async () => {
    try { const r = await post('/api/clients', { name: $('#cName', f).value, kana: $('#cKana', f).value, start_date: $('#cStart', f).value }); d.close(); go(`#/client/${r.id}`); } catch (e) { handleError(e); }
  };
});
function addCycleDialog() {
  openForm(`<h2>期を追加</h2>
  <label>期（例：暫定期、第1期、第2期）</label><input type="text" id="yLabel">
  <div class="frm"><div class="row"><div><label>実施期間 開始日</label><input type="date" id="yStart"></div><div><label>実施期間 終了日</label><input type="date" id="yEnd"></div></div></div>
  <label class="chk"><input type="checkbox" id="yNoPrev"> 前回の計画がない（初回）ので、①モニタリングは登録しない</label>
  <div class="dlg-foot"><button type="button" class="btn" id="yCancel">やめる</button><button type="button" class="btn primary" id="yGo">追加</button></div>`, (f, d) => {
    $('#yCancel', f).onclick = () => d.close();
    $('#yGo', f).onclick = async () => {
      try {
        const r = await post('/api/cycles', { client_id: S.clientId, label: $('#yLabel', f).value, period_start: $('#yStart', f).value, period_end: $('#yEnd', f).value, no_prev_monitoring: $('#yNoPrev', f).checked });
        d.close(); go(`#/client/${S.clientId}/${r.id}`);
      } catch (e) { handleError(e); }
    };
  });
}

async function start() {
  const m = location.hash.match(/^#print=(\d+)-([1-5])$/);
  if (!m) { await route(); return; }
  await loadState();
  S.print = true; document.body.classList.add('printing');
  S.cycleId = +m[1]; S.stage = +m[2]; S.detail = await api(`/api/cycles/${S.cycleId}`); S.clientId = S.detail.cycle.client_id; renderDetail();
  $('#main').insertAdjacentHTML('afterbegin', '<div class="pbar"><button class="btn primary" id="doPrint">印刷する</button> <span class="small">この画面は印刷用です。閉じるときはタブを閉じてください。</span></div>');
  $('#doPrint').onclick = () => window.print();
  document.title = `${DOCS[S.stage].name} ${S.detail.cycle.label}`;
}
start().catch((e) => showMsg('読み込めませんでした', e.message));
