'use strict';
// GitHub Pages 用。server.py をブラウザの中（Pyodide）で動かし、/api/… への通信をそこへ回す。
// 記録はこのブラウザの IndexedDB に置く。ほかの端末や GitHub には送らない。
(() => {
  const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.29.3/full/';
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
  const handle = (method, path, body) => navigator.locks.request('kobetsu-shien', async () => {
    await pull();
    const [status, type, bytes] = py.globals.get('call')(method, path, body, navigator.userAgent);
    if (method !== 'GET') {
      try { await push(); } catch (e) {
        ver = -1; // 保存できなかった内容は使わない
        return new Response(JSON.stringify({ error: 'storage', message: 'このブラウザに保存できませんでした。空き容量を確かめてください。' }), { status: 507, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return new Response(bytes, { status, headers: { 'Content-Type': type } });
  });

  window.fetch = async (input, opt = {}) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, opt);
    const body = opt.body == null ? new Uint8Array() : new Uint8Array(await new Response(opt.body).arrayBuffer());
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
    await new Promise((ok, ng) => { const s = document.createElement('script'); s.src = PYODIDE + 'pyodide.js'; s.onload = ok; s.onerror = () => ng(new Error('必要な部品を読み込めませんでした。ネットの接続を確かめて、開き直してください。')); document.head.appendChild(s); });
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
    // 準備ができてから、画面のプログラムを動かす
    const held = document.querySelector('script[type="text/held"]');
    const s = document.createElement('script');
    if (held.dataset.src) s.src = held.dataset.src; else s.textContent = held.textContent;
    document.body.appendChild(s); veil.remove();
  }
  boot().catch((e) => { veil.textContent = e.message || String(e); console.error(e); });
})();
