'use strict';
// 個別支援計画 書類管理 ― 職員の画面
// 日付の順番の判定はこの端末側（server.py）で行い、この画面はその結果を表示する。

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MARK = '①②③④⑤';
const jp = (d) => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${+y}年${+m}月${+dd}日`; };
const ts = (t) => (t ? t.replace('T', ' ').replace(/\+09:00$/, '') : '');

const S = { clients: [], today: '', clientId: null, cycleId: null, detail: null, stage: null, dateOk: true, pollTimer: null };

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

const inp = (k, c, ro, type = 'text', attr = '') => `<input type="${type}" data-k="${k}" value="${esc(c[k] ?? '')}" ${ro ? 'disabled' : ''} ${attr}>`;
const ta = (k, c, ro) => `<textarea data-k="${k}" ${ro ? 'disabled' : ''}>${esc(c[k] ?? '')}</textarea>`;
const sel = (k, c, ro, opts) => `<select data-k="${k}" ${ro ? 'disabled' : ''}>${opts.map((o) => `<option ${(c[k] ?? '') === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;

const IV_METHODS = ['', '対面', 'テレビ電話など', 'そのほか'];
const interviewRow = (c, ro) => `<div><label>面接した日</label>${inp('iv_date', c, ro, 'date')}</div><div><label>面接の方法</label>${sel('iv_method', c, ro, IV_METHODS)}</div><div><label>面接した人</label>${inp('iv_by', c, ro)}</div>`;
function formAssessment(c, ro) {
  let h = `<div class="row"><div><label>記録者</label>${inp('recorder', c, ro)}</div>${interviewRow(c, ro)}<div><label>面接の目的を説明し、理解を得た</label>${sel('iv_explained', c, ro, ['', 'はい'])}</div></div>
  <div class="row"><div><label>本人が希望する生活</label>${ta('wish', c, ro)}</div><div><label>意思決定の支援で配慮したこと（必要なとき）</label>${ta('decision', c, ro)}</div></div>
  <p class="small">評価基準（参考）　A：問題なくできる、B：支援があればできる、C：特性的に困難<br>社会生活スキル：A（1点）、B（0.5点）、C（0点）として10点以上であれば就労可能と評価する<br>身体面：C（1点）、B（0.5点）、A（0点）として5点以上で施設利用の検討を行う</p>`;
  ASSESS.forEach((sec, si) => {
    h += `<table class="grid"><tr><td class="cat" colspan="4">${esc(sec.head)}</td></tr>
    <tr><th style="width:16%">区分</th><th>アセスメント内容</th><th>結果</th><th style="width:34%">課題をクリアするために、本人が必要だと思うこと／セルフケアの方法・スキルアップのための目標・助言など</th></tr>`;
    sec.groups.forEach((g, gi) => {
      g.items.forEach((it, ii) => {
        h += `<tr>${ii === 0 ? `<td rowspan="${g.items.length}">${esc(g.name)}</td>` : ''}<td>${esc(it)}</td><td class="c">${sel(`a_${si}_${gi}_${ii}`, c, ro, ['', 'A', 'B', 'C'])}</td>${ii === 0 ? `<td rowspan="${g.items.length}">${ta(`c_${si}_${gi}`, c, ro)}</td>` : ''}</tr>`;
      });
    });
    h += '</table>';
  });
  return h;
}
// 作成年月日の時点の年齢
function ageAt(birth, day) {
  if (!birth || !day || birth > day) return '';
  return String(+day.slice(0, 4) - +birth.slice(0, 4) - (day.slice(5) < birth.slice(5) ? 1 : 0));
}
// 利用者の情報。診断名・住所・電話は、今お使いのシステムと同じく③原案だけに出す
function personRows(c, ro) {
  const f = (k, label, type) => `<div><label>${label}</label>${inp(k, c, ro, type)}</div>`;
  const age = `<div><label>年齢（作成日の時点）</label>${inp('age', c, ro, 'text', 'readonly')}</div>`;
  if (S.stage === 5) return `<div class="row four">${f('sabikan', 'サービス管理責任者')}${f('birth', '生年月日', 'date')}${age}${f('use_start', '利用開始日', 'date')}</div>`;
  return `<div class="row"><div><label>サービス管理責任者</label>${inp('sabikan', c, ro)}</div><div></div></div><div class="row">${f('birth', '生年月日', 'date')}${age}${f('diagnosis', '診断名')}</div><div class="row">${f('address', '住所')}${f('phone', '電話')}${f('use_start', '利用開始日', 'date')}</div>`;
}
function formPlan(c, ro) {
  let h = `${personRows(c, ro)}
  <div class="row"><div><label>本人の生活に対する意向</label>${ta('wish_self', c, ro)}</div>
  <div><label>家族の生活に対する意向${ro ? '' : '<span class="small">（聞けないときは理由を書く）</span>'}</label>${ta('wish_family', c, ro)}</div></div>
  <label>支援における総合的な方針</label>${ta('policy', c, ro)}
  <label>生活全般の質を向上させるための課題</label>${ta('issues', c, ro)}
  <div class="row"><div><label>長期目標（${inp('long_years', c, ro, 'number', 'min="1" max="9" style="width:60px"')} 年後）</label>${ta('long_goal', c, ro)}</div>
  <div><label>短期目標（${inp('short_months', c, ro, 'number', 'min="1" max="24" style="width:60px"')} ヶ月後）</label>${ta('short_goal', c, ro)}</div></div>
  <table class="grid"><tr><th style="width:52px"></th><th>短期目標（期間・頻度も）</th><th>ご本人が取り組むこと</th><th>支援内容</th><th style="width:15%">社会資源</th></tr>`;
  PLAN_ROWS.forEach((r, i) => { h += `<tr><th>${r}</th><td>${ta(`r${i}_goal`, c, ro)}</td><td>${ta(`r${i}_self`, c, ro)}</td><td>${ta(`r${i}_support`, c, ro)}</td><td>${ta(`r${i}_resource`, c, ro)}</td></tr>`; });
  return h + `</table><label>サービスを提供するうえでの留意事項</label>${ta('cautions', c, ro)}`;
}
function formMinutes(c, ro) {
  let h = `<div class="row"><div><label>サービス管理責任者</label>${inp('sabikan', c, ro)}</div><div></div></div><label>参加者</label><div class="row">`;
  for (let i = 0; i < 12; i++) h += `<div>${inp(`p${i}`, c, ro)}</div>`;
  h += '</div><label>欠席者</label><div class="row">';
  for (let i = 0; i < 8; i++) h += `<div>${inp(`x${i}`, c, ro)}</div>`;
  h += `</div><div class="row"><div><label>本人の出席${ro ? '' : '<span class="small">（原則は同席）</span>'}</label>${sel('attend', c, ro, ['', '同席', 'テレビ電話など', '欠席'])}</div>
  <div><label>同席でないときの理由</label>${inp('attend_reason', c, ro)}</div></div>
  <label>会議で改めて確かめた本人の意向</label>${ta('wish_confirm', c, ro)}
  <label>議事録 ${ro ? '' : '<button type="button" class="btn sm" id="tplBtn">テンプレート読み出し</button>'}</label>
  <textarea data-k="body" style="min-height:300px" ${ro ? 'disabled' : ''}>${esc(c.body ?? '')}</textarea>`;
  return h;
}
function formMonitoring(c, ro) {
  let h = `<div class="row"><div><label>計画作成者</label>${inp('planner', c, ro)}</div><div><label>担当指導員</label>${inp('staff', c, ro)}</div><div><label>サービス管理責任者</label>${inp('sabikan', c, ro)}</div></div>
  <div class="row">${interviewRow(c, ro)}<div><label>家族などとの連絡</label>${inp('iv_family', c, ro)}</div></div>
  <div class="row"><div><label>長期目標（${inp('long_years', c, ro, 'number', 'min="1" max="9" style="width:60px"')} 年後）</label>${ta('long_goal', c, ro)}</div><div><label>長期目標について振り返り</label>${ta('long_review', c, ro)}</div></div>
  <div class="row"><div><label>短期目標（${inp('short_months', c, ro, 'number', 'min="1" max="12" style="width:60px"')} ヶ月後）</label>${ta('short_goal', c, ro)}</div><div><label>短期目標について振り返り</label>${ta('short_review', c, ro)}</div></div>
  <table class="grid"><tr><th style="width:52px"></th><th>目的</th><th>本人が取り組むこと</th><th>自己評価</th><th style="width:110px">評価</th><th>職員より</th></tr>`;
  PLAN_ROWS.forEach((r, i) => { h += `<tr><th>${r}</th><td>${ta(`m${i}_goal`, c, ro)}</td><td>${ta(`m${i}_self`, c, ro)}</td><td>${ta(`m${i}_selfeval`, c, ro)}</td><td>${sel(`m${i}_eval`, c, ro, ['', '達成', '一部達成', '未達成'])}</td><td>${ta(`m${i}_staff`, c, ro)}</td></tr>`; });
  return h + `</table><div class="row"><div><label>計画の見直しの結果</label>${sel('review', c, ro, ['', '計画を変更する', '変更せず続ける'])}</div><div><label>見直しの理由</label>${inp('review_reason', c, ro)}</div></div>`;
}
const FORMS = { 1: formMonitoring, 2: formAssessment, 3: formPlan, 4: formMinutes, 5: formPlan };

// 未記入の項目を探す（完了にする前の確認用。保存は止めない）
function missingItems(stage, c) {
  const out = []; const need = (k, label) => { if (!(c[k] || '').trim()) out.push(label); };
  if (stage === 1) {
    [['planner', '計画作成者'], ['staff', '担当指導員'], ['sabikan', 'サービス管理責任者'], ['long_years', '長期目標の年数'], ['short_months', '短期目標の月数'], ['long_goal', '長期目標'], ['long_review', '長期目標の振り返り'], ['short_goal', '短期目標'], ['short_review', '短期目標の振り返り'], ['iv_date', '面接した日'], ['iv_method', '面接の方法'], ['iv_by', '面接した人'], ['iv_family', '家族などとの連絡'], ['review', '計画の見直しの結果']].forEach((x) => need(...x));
    let any = false;
    PLAN_ROWS.forEach((r, i) => { if (!(c[`m${i}_goal`] || '').trim()) return; any = true; need(`m${i}_selfeval`, `${r}の自己評価`); need(`m${i}_eval`, `${r}の評価`); need(`m${i}_staff`, `${r}の職員より`); });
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
    PLAN_ROWS.forEach((r, i) => { if (!(c[`r${i}_goal`] || '').trim()) return; any = true; need(`r${i}_self`, `${r}の本人が取り組むこと`); need(`r${i}_support`, `${r}の支援内容`); });
    if (!any) out.push('短期目標の行（就労・訓練など）');
  }
  return out;
}
// ③原案と⑤確定で書き方が違う項目
const PLAN_LABELS = { sabikan: 'サービス管理責任者', birth: '生年月日', use_start: '利用開始日', wish_self: '本人の意向', wish_family: '家族の意向', issues: '課題', cautions: '留意事項', policy: '総合的な方針', long_years: '長期目標の年数', long_goal: '長期目標', short_months: '短期目標の月数', short_goal: '短期目標' };
PLAN_ROWS.forEach((r, i) => { PLAN_LABELS[`r${i}_goal`] = `${r}の短期目標`; PLAN_LABELS[`r${i}_self`] = `${r}の本人が取り組むこと`; PLAN_LABELS[`r${i}_support`] = `${r}の支援内容`; PLAN_LABELS[`r${i}_resource`] = `${r}の社会資源`; });
const planDiff = (a, b) => Object.keys(PLAN_LABELS).filter((k) => (a[k] || '').trim() !== (b[k] || '').trim()).map((k) => PLAN_LABELS[k]);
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
    PLAN_ROWS.forEach((_, i) => { c[`m${i}_goal`] = p[`r${i}_goal`] || ''; c[`m${i}_self`] = p[`r${i}_self`] || ''; });
    return c;
  }
  return {};
}

// ── 一覧 ────────────────────────────────────
async function loadState() {
  const st = await api('/api/state');
  S.clients = st.clients; S.today = st.today;
  $('#todayLabel').textContent = jp(st.today);
  $('#clientList').innerHTML = S.clients.map((c) => `<li data-id="${c.id}" class="${c.id === S.clientId ? 'on' : ''}">${noticeCount(c)}${esc(c.name)}<span class="kana">${esc(c.kana)}</span></li>`).join('');
  $$('#clientList li').forEach((li) => { li.onclick = () => selectClient(+li.dataset.id); });
}
const noticeCount = (c) => { const n = c.cycles.reduce((t, y) => t + (y.notices || []).length, 0); return n ? `<span class="cnt" title="お知らせ">${n}</span>` : ''; };
// 最初の画面：全員分のお知らせ（更新の時期・期間の空白など）
function renderHome() {
  const items = [];
  S.clients.forEach((c) => c.cycles.forEach((y) => (y.notices || []).forEach((n) => items.push({ c, y, n }))));
  items.sort((a, b) => (a.n.level === 'ng' ? 0 : 1) - (b.n.level === 'ng' ? 0 : 1));
  $('#main').innerHTML = `<h2 class="title">お知らせ</h2><p class="period">計画の更新時期、期間の空白、確定の遅れを、全員分まとめて表示しています。</p>
  ${items.length ? `<ul class="nlist">${items.map((x, i) => `<li class="go ${x.n.level}" data-i="${i}"><b>${esc(x.c.name)}</b>　${esc(x.n.text)}</li>`).join('')}</ul>` : '<p class="note">お知らせはありません。</p>'}
  <p class="empty">左から利用者を選ぶと、書類の画面が開きます。</p>`;
  $$('.nlist li').forEach((li) => { li.onclick = () => { const x = items[+li.dataset.i]; selectClient(x.c.id, x.y.id); }; });
}
$('#home').onclick = async () => { S.clientId = null; S.cycleId = null; S.detail = null; S.stage = null; await loadState(); renderHome(); };

async function selectClient(id, cycleId) {
  S.clientId = id; S.stage = null;
  const cl = S.clients.find((c) => c.id === id);
  S.cycleId = cycleId || (cl.cycles.length ? cl.cycles[cl.cycles.length - 1].id : null);
  await refresh();
}
async function refresh() {
  await loadState();
  S.detail = S.cycleId ? await api(`/api/cycles/${S.cycleId}`) : null;
  render();
}

function stepCard(s) {
  const cur = s.current;
  let badge = '<span class="badge none">未登録</span>'; let dt = '―'; let meta = '';
  if (s.skipped) { badge = '<span class="badge none">前回計画なし</span>'; }
  else if (cur) {
    badge = cur.status === 'done' ? '<span class="badge done">完了</span>' : '<span class="badge draft">作成中</span>';
    if (cur.kind === 'handwritten') badge += '<span class="badge paper">手書きPDF</span>';
    dt = jp(cur.doc_date);
    if (s.needs_sign && cur.status === 'done') meta += s.signed_roles.length === 2 ? '署名：済み<br>' : `<span class="badge ng">署名待ち ${s.signed_roles.length}/2</span><br>`;
    meta += `登録 ${ts(cur.recorded_at)}`;
  }
  return `<button class="step s${s.stage} ${s.skipped ? 'skip' : ''} ${S.stage === s.stage ? 'on' : ''}" data-stage="${s.stage}">
    <div class="no">${MARK[s.stage - 1]} ${esc(s.date_label)}</div><div class="nm">${esc(s.name)}</div>
    <div>${badge}</div><div class="dt">${dt}</div><div class="meta">${meta}</div></button>`;
}

function render() {
  const main = $('#main');
  const cl = S.clients.find((c) => c.id === S.clientId);
  if (!cl) { renderHome(); return; }
  let h = `<h2 class="title">${esc(cl.name)} 様</h2>
  <div class="tabs">${cl.cycles.map((cy) => `<span class="tab ${cy.id === S.cycleId ? 'on' : ''}" data-cy="${cy.id}">移行支援：${esc(cy.label)}</span>`).join('')}
  <button class="btn sm" id="addCycle">＋ 期を追加</button></div>`;
  if (!S.detail) { main.innerHTML = h + '<p class="empty">「＋ 期を追加」から、計画の期を作ってください。</p>'; bindTop(); return; }
  const cy = S.detail.cycle;
  h += `<p class="period">実施期間：${jp(cy.period_start)} ～ ${jp(cy.period_end)}　／　日付は ①→⑤ の順に進みます（同じ日は可、さかのぼりは不可）</p>
  ${(S.detail.notices || []).length ? `<ul class="nlist">${S.detail.notices.map((n) => `<li class="${n.level}">${esc(n.text)}</li>`).join('')}</ul>` : ''}
  <div class="flow">${S.detail.stages.map(stepCard).join('')}</div><div id="doc"></div>
  <details class="panel log"><summary>記録簿（この端末のタイムスタンプ・変更不可）</summary>
  <div class="bar"><button class="btn sm" id="verifyBtn">記録簿に書き換えが無いか確かめる</button><span id="verifyOut" class="small"></span></div>
  <table class="grid"><tr><th style="width:170px">日時（この端末）</th><th style="width:210px">できごと</th><th>内容</th></tr>
  ${S.detail.audit.map((a) => `<tr><td>${ts(a.at)}</td><td>${esc(ACTION[a.action] || a.action)}</td><td class="small">${esc(auditText(a))}</td></tr>`).join('')}</table></details>`;
  main.innerHTML = h; bindTop();
  $$('.step').forEach((b) => { b.onclick = () => { S.stage = +b.dataset.stage; render(); }; });
  $('#verifyBtn').onclick = async () => { const r = await api('/api/audit/verify'); $('#verifyOut').textContent = r.ok ? `書き換えは見つかりませんでした（${r.count}件を照合）` : `記録 ${r.broken_at} 番で不一致が見つかりました`; };
  if (S.stage) renderDoc();
}
function bindTop() {
  $$('.tab').forEach((t) => { t.onclick = () => { S.cycleId = +t.dataset.cy; S.stage = null; refresh(); }; });
  $('#addCycle').onclick = addCycleDialog;
}
const ACTION = { 'client.create': '利用者を追加', 'cycle.create': '期を追加', 'version.save': '書類を登録', 'version.replace': '手書きPDFで差し替え',
  'sign_request.create': '署名用URLを発行', 'signature.create': '署名を登録', 'delivery.create': '計画書を渡した記録', 'version.save.rejected': '登録を拒否（日付）', 'version.replace.rejected': '差し替えを拒否（日付）', 'signature.rejected': '署名を拒否（日付）' };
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

// ── 書類の画面 ─────────────────────────────────
function renderDoc() {
  const s = S.detail.stages[S.stage - 1]; const el = $('#doc'); const cur = s.current;
  if (s.skipped) { el.innerHTML = `<div class="panel"><h3>${MARK[0]} ${esc(s.name)}</h3><p class="note">この期は「前回の計画なし（初回）」として作られているため、モニタリングは登録しません。②アセスメントから始めてください。</p></div>`; return; }
  const ro = !!cur && cur.status === 'done';
  const content = { ...(cur ? cur.content : initialContent(S.stage)) };
  if (!ro && (S.stage === 3 || S.stage === 5)) {
    if (content.use_start === undefined) content.use_start = S.detail.cycle.client_start || '';
    content.age = ageAt(content.birth, cur ? cur.doc_date : '');
  }
  let h = `<div class="panel"><h3>${MARK[S.stage - 1]} ${esc(s.name)}　<span class="small">${esc(S.detail.cycle.client_name)} 様／${esc(S.detail.cycle.label)}</span></h3>`;
  if (cur) h += `<p class="stamp">登録日時（この端末の時計）：<b>${ts(cur.recorded_at)}</b>　第${cur.seq}版　${cur.kind === 'handwritten' ? '手書きPDF' : '画面入力'}　${cur.status === 'done' ? '完了' : '作成中'}</p>`;
  if (!ro && s.blocked_reason) h += `<p class="note warn">${esc(s.blocked_reason)}（作成中の保存はできますが、「完了」にはできません）</p>`;
  if (cur && cur.kind === 'handwritten') {
    h += `<div class="note">この版は<strong>手書きPDF</strong>です。<a href="/api/files/${cur.id}" target="_blank" rel="noopener">${esc(cur.file_name)} を開く</a><br>
    ${esc(s.date_label)}（紙に書いた日付）：<b>${jp(cur.doc_date)}</b>　／　アップロード日時：<b>${ts(cur.recorded_at)}</b>
    ${s.needs_sign ? `<br>紙の署名日　本人：<b>${jp(cur.paper_sign_honnin)}</b>　サービス管理責任者：<b>${jp(cur.paper_sign_sabikan)}</b>` : ''}<br>差し替えの理由：${esc(cur.reason)}</div>
    <p class="small no-print">下は、差し替える前に画面で入力されていた内容（参考）です。正しい内容はPDFを見てください。</p>`;
  }
  if (S.stage === 5 && cur && cur.kind === 'system') {
    const base = S.detail.stages[2].current;
    if (base && base.kind === 'handwritten') h += '<p class="note no-print">原案は手書きPDFに差し替えられています。確定した計画書と内容が合っているか、PDFと見比べてください。</p>';
    else if (base) { const df = planDiff(base.content, content); if (df.length) h += `<p class="note no-print">原案から変わった項目：${esc(df.join('、'))}。会議の議事録に、変えた理由が書かれているか確かめてください。</p>`; }
  }
  h += `<div class="frm" id="frm"><div class="datebox"><label>${esc(s.date_label)}</label><input type="date" id="docDate" value="${esc(cur ? cur.doc_date : '')}" ${ro ? 'disabled' : ''}>
  ${ro ? '' : '<div class="small">この日付は、前後の書類の日付と順番が合っているか自動で確かめます。</div>'}</div>${FORMS[S.stage](content, ro)}</div>`;

  // 署名
  if (s.needs_sign && cur && cur.status === 'done' && cur.kind === 'system') {
    h += '<div class="sigblock"><label style="font-weight:700;display:block;margin-top:14px">署名</label><div class="sigs">';
    Object.entries(S.detail.roles).forEach(([role, label]) => {
      const sg = cur.signatures.find((x) => x.role === role);
      h += sg ? `<div class="sig"><img data-api-src="/api/signatures/${sg.id}.png" alt="${esc(label)}の署名"><b>${esc(label)}</b>　${esc(sg.signer_name)}<br><span class="small">署名日 ${jp(sg.sign_date)}／署名日時 ${ts(sg.signed_at)}</span>${sg.statement ? `<div class="stmt">${esc(sg.statement).replace(/\n/g, '<br>')}</div>` : ''}</div>`
        : `<div class="sig wait"><b>${esc(label)}</b><br>まだ署名がありません</div>`;
    });
    h += '</div></div>';
  }
  // 計画書を渡した記録
  if (S.stage === 5 && s.complete) {
    const dl = s.deliveries || [];
    h += `<div class="deliv"><label style="font-weight:700;display:block;margin-top:14px">計画書を渡した記録</label>${dl.length ? `<table class="grid"><tr><th>渡した相手</th><th>日付</th><th>方法</th><th>名前</th><th>備考</th><th>登録日時</th></tr>
    ${dl.map((x) => `<tr><td>${esc(x.recipient_label)}</td><td>${jp(x.delivered_on)}</td><td>${esc(x.method)}</td><td>${esc(x.to_name)}</td><td>${esc(x.note)}</td><td>${ts(x.recorded_at)}</td></tr>`).join('')}</table>` : '<p class="small">まだ記録がありません。</p>'}</div>`;
  }
  // 操作
  h += '<div class="bar">';
  if (!ro) h += '<button class="btn" id="saveDraft">作成中で保存</button><button class="btn primary" id="saveDone">完了として登録</button>';
  if (ro && s.needs_sign && cur.kind === 'system' && s.signed_roles.length < 2) h += '<button class="btn primary" id="signBtn">📱 署名</button>';
  if (S.stage === 5 && s.complete) h += '<button class="btn primary" id="delivBtn">渡した記録を付ける</button>';
  if (cur) h += '<button class="btn warn" id="replaceBtn">手書きPDFで差し替え</button><button class="btn" id="printBtn">印刷用表示</button>';
  h += '<span class="sp"></span></div>';
  if (ro) h += '<p class="small no-print">完了した書類は画面から書き換えられません。内容を直すときは、紙に手書きしたものをPDFにして「手書きPDFで差し替え」から出し直します（元の版は履歴に残ります）。</p>';
  // 履歴
  if (s.versions.length) {
    h += `<details class="no-print" ${s.versions.length > 1 ? 'open' : ''}><summary><b>版の履歴（${s.versions.length}件・消えません）</b></summary><table class="grid">
    <tr><th>版</th><th>種類</th><th>状態</th><th>${esc(s.date_label)}</th><th>登録・アップロード日時</th><th>署名</th><th>理由・ファイル</th></tr>
    ${s.versions.map((v) => `<tr><td>第${v.seq}版${v.id === cur.id ? '（現在）' : ''}</td><td>${v.kind === 'handwritten' ? '手書きPDF' : '画面入力'}</td><td>${v.status === 'done' ? '完了' : '作成中'}</td><td>${jp(v.doc_date)}</td><td>${ts(v.recorded_at)}</td>
      <td class="small">${v.kind === 'handwritten' ? (v.paper_sign_honnin ? `紙：本人 ${v.paper_sign_honnin}／サビ管 ${v.paper_sign_sabikan}` : '') : v.signatures.map((x) => `${x.role_label} ${x.sign_date}`).join('／')}</td>
      <td class="small">${esc(v.reason)} ${v.file_name ? `<a href="/api/files/${v.id}" target="_blank" rel="noopener">${esc(v.file_name)}</a>` : ''}</td></tr>`).join('')}</table></details>`;
  }
  el.innerHTML = h + '</div>';
  $$('#frm textarea').forEach((t) => { t.style.height = Math.max(64, t.scrollHeight + 4) + 'px'; });

  if (!ro) {
    S.dateOk = true;
    const dateEl = $('#docDate');
    dateEl.onchange = () => precheck(dateEl, {}, true);
    const bd = $('[data-k="birth"]');
    if (bd) { const upd = () => { $('[data-k="age"]').value = ageAt(bd.value, dateEl.value); }; bd.addEventListener('change', upd); dateEl.addEventListener('change', upd); }
    $('#saveDraft').onclick = () => save('draft');
    $('#saveDone').onclick = () => save('done');
    const tpl = $('#tplBtn'); if (tpl) tpl.onclick = () => { const b = $('[data-k="body"]'); if (!b.value.trim() || confirm('今の議事録の内容をテンプレートで置き換えますか？')) b.value = MINUTES_TEMPLATE; };
  }
  if ($('#signBtn')) $('#signBtn').onclick = signDialog;
  if ($('#replaceBtn')) $('#replaceBtn').onclick = replaceDialog;
  if ($('#delivBtn')) $('#delivBtn').onclick = deliveryDialog;
  if ($('#printBtn')) $('#printBtn').onclick = () => window.open(`${location.pathname}#print=${S.cycleId}-${S.stage}`, '_blank');
  if (S.print) printify();
}

// 印刷用表示：入力欄を文字に置き換え、見出しと登録日時を付ける
function printify() {
  const s = S.detail.stages[S.stage - 1]; const cy = S.detail.cycle; const cur = s.current;
  $$('#frm textarea, #frm input, #frm select').forEach((e) => {
    const d = document.createElement('div'); d.className = 'pv';
    d.textContent = e.type === 'date' ? (e.value ? jp(e.value) : '') : e.value; e.replaceWith(d);
  });
  const head = document.createElement('div');
  head.innerHTML = `<div class="screen-only pbar"><button class="btn primary" id="doPrint">印刷する</button> <span class="small">この画面は印刷用です。閉じるときはタブを閉じてください。</span></div>
  <h1 class="ptitle">移行支援 ${esc(s.name)}　${esc(cy.label)}</h1>
  <p class="pmeta">実施期間：${jp(cy.period_start)} ～ ${jp(cy.period_end)}　／　利用者氏名：${esc(cy.client_name)} 様</p>`;
  const panel = $('#doc .panel'); panel.prepend(head);
  if (cur) {
    const foot = document.createElement('p'); foot.className = 'pfoot';
    foot.textContent = `システム登録日時 ${ts(cur.recorded_at)}（第${cur.seq}版・${cur.kind === 'handwritten' ? '手書きPDF' : '画面入力'}）`;
    panel.append(foot);
  }
  $('#doPrint').onclick = () => window.print();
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
function setSaveEnabled(ok) { S.dateOk = ok; ['#saveDraft', '#saveDone'].forEach((id) => { const b = $(id); if (b) b.disabled = !ok; }); }

async function save(status) {
  const dateEl = $('#docDate');
  if (!dateEl.value) { dateEl.classList.add('bad'); showMsg('日付が入っていません', `${S.detail.stages[S.stage - 1].date_label}を入力してください。`); return; }
  const content = {}; $$('#frm [data-k]').forEach((e) => { content[e.dataset.k] = e.value; });
  if (status === 'done') { const miss = missingItems(S.stage, content); if (miss.length && !(await confirmMissing(miss))) return; }
  try {
    await post('/api/documents/save', { cycle_id: S.cycleId, stage: S.stage, status, doc_date: dateEl.value, content });
    await refresh();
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

// ── スマホで署名 ──────────────────────────────
async function signDialog() {
  let r;
  try { r = await post('/api/sign-requests', { cycle_id: S.cycleId, stage: S.stage }); } catch (e) { return handleError(e); }
  openForm(`<h2>📱 署名</h2>
  <p>下の「署名ページを開く」を押して、本人とサービス管理責任者が順に指で署名します。記録はこのブラウザの中だけにあるため、別の端末では開けません。スマホで署名するときは、最初からスマホでこのページを使ってください。</p>
  <div class="qr">${r.qr ? '<canvas id="qrCv"></canvas>' : ''}<div style="flex:1;min-width:220px">
  <p class="small">有効期限：${ts(r.expires_at)} まで（30分）。署名日はこの端末の今日の日付で記録され、順番が合わないときは署名できません。</p>
  <p><a href="${esc(r.local_url)}" target="_blank" rel="noopener">署名ページを開く</a></p>
  <p id="signStat" class="note"></p></div></div>
  <div class="dlg-foot"><button type="button" class="btn primary" id="sClose">閉じる</button></div>`, (f, d) => {
    if (r.qr) {
      const cv = $('#qrCv', f); const n = r.qr.length; const px = Math.max(3, Math.floor(200 / n));
      cv.width = cv.height = n * px; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000';
      r.qr.forEach((row, y) => row.forEach((v, x) => { if (v) g.fillRect(x * px, y * px, px, px); }));
    }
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
$('#addClient').onclick = () => openForm(`<h2>利用者を追加</h2>
  <label>氏名</label><input type="text" id="cName"><label>フリガナ</label><input type="text" id="cKana">
  <label>利用開始日</label><input type="date" id="cStart">
  <div class="dlg-foot"><button type="button" class="btn" id="cCancel">やめる</button><button type="button" class="btn primary" id="cGo">追加</button></div>`, (f, d) => {
  $('#cCancel', f).onclick = () => d.close();
  $('#cGo', f).onclick = async () => {
    try { const r = await post('/api/clients', { name: $('#cName', f).value, kana: $('#cKana', f).value, start_date: $('#cStart', f).value }); d.close(); await loadState(); await selectClient(r.id); } catch (e) { handleError(e); }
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
        d.close(); S.cycleId = r.id; S.stage = null; await refresh();
      } catch (e) { handleError(e); }
    };
  });
}

async function start() {
  await loadState();
  const m = location.hash.match(/^#print=(\d+)-([1-5])$/);
  if (!m) { renderHome(); return; }
  S.print = true; document.body.classList.add('printing');
  S.cycleId = +m[1]; S.detail = await api(`/api/cycles/${S.cycleId}`);
  S.clientId = S.detail.cycle.client_id; S.stage = +m[2]; render();
  document.title = `${S.detail.stages[S.stage - 1].name} ${S.detail.cycle.label}`;
}
start().catch((e) => showMsg('読み込めませんでした', e.message));
