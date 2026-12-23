'use strict';
// GitHub Pages 用。server.py をブラウザの中（Pyodide）で動かし、/api/… への通信をそこへ回す。
// 記録はこのブラウザの IndexedDB に置く。GitHub には送らない。
// スマホの署名だけは、QRコードを読んだスマホと WebRTC で直接つないで受け取る。相手を見つけるために PeerJS の無料サービスを使う。
(() => {
  const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.29.3/full/';
  const PEERJS = ['https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js', 'sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu'];
  const me = document.currentScript;
  const BASE = new URL('.', me.src).href;
  const realFetch = window.fetch.bind(window);

  // ── 待っている間の表示 ──
  const veil = document.createElement('div');
  veil.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#f3f5f8;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;font:16px/1.8 "BIZ UDPGothic","Hiragino Sans","Yu Gothic UI",sans-serif;color:#1c2733';
  veil.textContent = '準備しています…（初めて開くときは、1分ほどかかることがあります）';
  document.body.appendChild(veil);

  // ── ブラウザの保存場所 ──
  const openIdb = () => new Promise((ok, ng) => {
    const r = indexedDB.open('kobetsu-shien', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
  });
  const readIdb = (idb, fn) => new Promise((ok, ng) => {
    const r = fn(idb.transaction('files').objectStore('files')); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
  });

  let py, idb, ver = -1; const known = new Set();

  // ほかのタブで書き込まれていたら、読み直してから使う
  async function pull() {
    const v = (await readIdb(idb, (s) => s.get('ver'))) || 0;
    if (v === ver) return;
    py.globals.get('close_db')();
    if (v) {
      const keys = await readIdb(idb, (s) => s.getAllKeys());
      for (const k of keys) {
        if (k === 'ver' || (k !== 'kobetsu.db' && known.has(k))) continue;
        py.FS.writeFile('/data/' + k, await readIdb(idb, (s) => s.get(k))); known.add(k);
      }
    }
    py.globals.get('open_db')();
    ver = v;
    if (!v) await push();
  }
  // データベースと新しいPDFを、1回でまとめて保存する
  async function push() {
    const put = [['kobetsu.db', py.FS.readFile('/data/kobetsu.db')]];
    for (const n of py.FS.readdir('/data/uploads')) {
      const k = 'uploads/' + n;
      if (n[0] !== '.' && !known.has(k)) put.push([k, py.FS.readFile('/data/' + k)]);
    }
    await new Promise((ok, ng) => {
      const t = idb.transaction('files', 'readwrite'); const s = t.objectStore('files');
      put.forEach(([k, b]) => s.put(b, k)); s.put(ver + 1, 'ver');
      t.oncomplete = ok; t.onerror = t.onabort = () => ng(t.error);
    });
    put.forEach(([k]) => known.add(k)); ver += 1;
  }

  // 読む・処理する・保存するを、タブをまたいで1つずつ行う
  const handle = (method, path, body, agent = navigator.userAgent) => navigator.locks.request('kobetsu-shien', async () => {
    await pull();
    const [status, type, bytes] = py.globals.get('call')(method, path, body, agent);
    if (method !== 'GET') {
      try { await push(); } catch (e) {
        ver = -1; // 保存できなかった内容は使わない
        return new Response(JSON.stringify({ error: 'storage', message: 'このブラウザに保存できませんでした。空き容量を確かめてください。' }), { status: 507, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return new Response(bytes, { status, headers: { 'Content-Type': type } });
  });

  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  const loadScript = (src, integrity) => new Promise((ok, ng) => {
    const s = document.createElement('script'); s.src = src; if (integrity) { s.integrity = integrity; s.crossOrigin = 'anonymous'; }
    s.onload = ok; s.onerror = () => ng(new Error('必要な部品を読み込めませんでした。ネットの接続を確かめて、開き直してください。')); document.head.appendChild(s);
  });
  const limit = (p, ms, msg) => { let t; return Promise.race([p, new Promise((_, ng) => { t = setTimeout(() => ng(new Error(msg)), ms); })]).finally(() => clearTimeout(t)); };

  // ── スマホ・iPadの署名：PC側（つながるのを待つ） ──
  const newId = () => 'ksk-' + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const OPEN_PATHS = /^\/api\/(sign\/[A-Za-z0-9_-]{20,64}|pad\/[A-Za-z0-9_-]{20,64}(\/open)?)$/;
  const hosts = {}; // sign=QRコードごとの署名用（タブごと）、pad=iPad用（番号を変えずに使い続ける）
  function hostPeer(kind = 'sign', id = newId()) {
    const host = hosts[kind];
    if (host && !(host.peer && host.peer.destroyed)) { if (host.peer && host.peer.disconnected) host.peer.reconnect(); return host.ready; }
    const h = { peer: null, ready: null };
    h.ready = (async () => {
      if (!window.Peer) await loadScript(...PEERJS);
      h.peer = new window.Peer(id);
      h.peer.on('connection', (c) => c.on('data', async (m) => {
        // 受け付けるのは、スマホの署名とiPadの署名アプリの入口だけ。ほかの書類は渡さない
        if (!m || typeof m.path !== 'string' || !OPEN_PATHS.test(m.path) || !['GET', 'POST'].includes(m.method) || String(m.body || '').length > 3e6) return;
        let out;
        try { const r = await handle(m.method, m.path, new TextEncoder().encode(m.body || ''), String(m.agent || '')); out = { id: m.id, status: r.status, body: await r.text() }; } catch (e) { out = { id: m.id, status: 500, body: JSON.stringify({ message: 'PCの画面で処理できませんでした。' }) }; }
        if (c.open) c.send(out);
      }));
      h.peer.on('disconnected', () => setTimeout(() => { if (!h.peer.destroyed && h.peer.disconnected) h.peer.reconnect(); }, 2000));
      await new Promise((ok, ng) => { h.peer.on('open', ok); h.peer.on('error', ng); });
      return id;
    })();
    h.ready.catch(() => { if (h.peer) h.peer.destroy(); if (hosts[kind] === h) delete hosts[kind]; });
    hosts[kind] = h; return h.ready;
  }
  // iPad用：つないだiPadがある間、どれか1つのタブが同じ番号で待ち続ける
  let padWaiting = false;
  function padId() { let v = localStorage.getItem('ksk-pad-host'); if (!v) { v = newId(); localStorage.setItem('ksk-pad-host', v); } return v; }
  function servePads() {
    if (padWaiting) return; padWaiting = true;
    navigator.locks.request('ksk-pad-host', async () => {
      for (;;) { // 読み直した直後は前の番号が残っていることがあるので、つながるまでくり返す
        try { await limit(hostPeer('pad', padId()), 15000, 'timeout'); } catch (e) { console.warn(e); if (hosts.pad && hosts.pad.peer) hosts.pad.peer.destroy(); delete hosts.pad; }
        await new Promise((r) => setTimeout(r, 4000));
      }
    });
  }
  async function padRequest(body) {
    const res = await handle('POST', '/api/pads', body);
    if (!res.ok) return res;
    const r = await res.json(); servePads();
    r.url = `${r.local_url}~${padId()}`; r.qr = JSON.parse(py.globals.get('make_qr')(r.url));
    return json(r);
  }
  async function signRequest(body) {
    const res = await handle('POST', '/api/sign-requests', body);
    if (!res.ok) return res;
    const r = await res.json();
    try {
      const id = await limit(hostPeer(), 15000, 'timeout');
      r.url = `${r.local_url}~${id}`; r.qr = JSON.parse(py.globals.get('make_qr')(r.url));
    } catch (e) { console.warn(e); r.qr = null; r.url = 'スマホとつなぐ準備ができませんでした。ネットの接続を確かめて、「閉じる」を押してからもう一度開いてください。'; }
    return json(r);
  }

  // ── スマホの署名：スマホ側（QRコードのURLで開いたとき） ──
  const phone = /\/(sign|pad)\.html$/.test(location.pathname) && location.hash.match(/^#[A-Za-z0-9_-]{20,64}~(ksk-[0-9a-f]{24})$/);
  let myPeer = null, line = null; const waiting = new Map();
  const LOST = /\/pad\.html$/.test(location.pathname) ? 'PCの画面とつながりませんでした。PCでこのシステムの画面を開いたままにして、同じWi-Fiにつないでください。つながると、名前が出ます。'
    : 'PCの画面とつながりませんでした。PCで署名の画面を開いたままにして、もう一度QRコードを読んでください。つながらないときは、PCと同じWi-Fiにしてください。';
  let dialing = null;
  const dial = () => { if (line && line.open) return Promise.resolve(line); if (!dialing) dialing = connect().finally(() => { dialing = null; }); return dialing; };
  async function connect() {
    if (!window.Peer) await loadScript(...PEERJS);
    if (myPeer) myPeer.destroy();
    const p = myPeer = new window.Peer();
    return limit(new Promise((ok, ng) => {
      p.on('error', () => ng(new Error(LOST)));
      p.on('open', () => {
        const c = p.connect(phone[1], { reliable: true });
        c.on('open', () => { line = c; ok(c); });
        c.on('data', (m) => { const w = waiting.get(m && m.id); if (w) { waiting.delete(m.id); w(m); } });
      });
    }), 25000, LOST);
  }
  async function viaPc(method, path, body) {
    try {
      const c = await dial(); const id = crypto.randomUUID();
      const m = await limit(new Promise((ok) => { waiting.set(id, ok); c.send({ id, method, path, body, agent: navigator.userAgent }); }), 20000, LOST);
      return new Response(m.body, { status: m.status, headers: { 'Content-Type': 'application/json' } });
    } catch (e) { line = null; return json({ error: 'peer', message: LOST }, 503); }
  }

  window.fetch = async (input, opt = {}) => {
    if (phone && typeof input === 'string' && input.startsWith('/api/')) return viaPc((opt.method || 'GET').toUpperCase(), input, opt.body || '');
    if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, opt);
    const body = opt.body == null ? new Uint8Array() : new Uint8Array(await new Response(opt.body).arrayBuffer());
    if (input === '/api/sign-requests') return signRequest(body);
    if (input === '/api/pads' && (opt.method || 'GET').toUpperCase() === 'POST') return padRequest(body);
    return handle((opt.method || 'GET').toUpperCase(), input, body);
  };

  // 署名の画像と、アップロードしたPDF
  const blobUrl = async (path) => { const r = await window.fetch(path); if (!r.ok) throw new Error('読み込めませんでした。'); return URL.createObjectURL(await r.blob()); };
  const fillImages = () => document.querySelectorAll('img[data-api-src]').forEach(async (im) => {
    const p = im.dataset.apiSrc; im.removeAttribute('data-api-src');
    try { im.src = await blobUrl(p); } catch (e) { im.alt = '署名の画像を読み込めませんでした'; }
  });
  new MutationObserver(fillImages).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('click', async (ev) => {
    const a = ev.target.closest && ev.target.closest('a[href^="/api/files/"]'); if (!a) return;
    ev.preventDefault();
    const w = window.open('', '_blank'); // 押した直後に開かないと、ポップアップとして止められる
    try { const u = await blobUrl(a.getAttribute('href')); if (w) w.location = u; else location.href = u; } catch (e) { if (w) w.close(); alert(e.message); }
  });

  async function boot() {
    if (!window.WebAssembly || !navigator.locks || !window.indexedDB) throw new Error('このブラウザでは動きません。新しい Chrome・Edge・Safari で開いてください。');
    await loadScript(PYODIDE + 'pyodide.js');
    py = await window.loadPyodide({ indexURL: PYODIDE });
    await py.loadPackage('sqlite3');
    py.FS.mkdirTree('/app'); py.FS.mkdirTree('/data/uploads');
    for (const f of ['server.py', 'qrencoder.py', 'bridge.py']) {
      const r = await realFetch(BASE + f, { cache: 'no-cache' }); if (!r.ok) throw new Error('プログラムを読み込めませんでした。');
      py.FS.writeFile('/app/' + f, new Uint8Array(await r.arrayBuffer()));
    }
    py.globals.set('BASE_URL', BASE);
    py.runPython(py.FS.readFile('/app/bridge.py', { encoding: 'utf8' }));
    idb = await openIdb();
    await navigator.locks.request('kobetsu-shien', pull);
    start();
    if (!/\/(sign|pad)\.html$/.test(location.pathname) && !location.hash.startsWith('#print=') && JSON.parse(await (await handle('GET', '/api/pads', new Uint8Array())).text()).pads.length) servePads();
  }
  // 準備ができてから、画面のプログラムを動かす
  function start() {
    const held = document.querySelector('script[type="text/held"]');
    const s = document.createElement('script');
    if (held.dataset.src) s.src = held.dataset.src; else s.textContent = held.textContent;
    document.body.appendChild(s); veil.remove();
  }
  if (phone) veil.textContent = 'PCの画面とつないでいます…';
  // iPadの署名アプリは、PCがまだ開いていなくても画面を出し、つながるのを待つ
  (phone ? (/\/pad\.html$/.test(location.pathname) ? dial().catch(() => {}).then(start) : dial().then(start)) : boot()).catch((e) => { veil.textContent = e.message || String(e); console.error(e); });
})();
