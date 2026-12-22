# -*- coding: utf-8 -*-
"""GitHub Pages で動く版を作る（server.py をブラウザの中で動かす）
    python tools/make_pages.py 出力フォルダ
"""
import os, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.abspath(sys.argv[1])
os.makedirs(OUT, exist_ok=True)


def conv(name, pairs):
    s = open(os.path.join(ROOT, "public", name), encoding="utf-8").read()
    for a, b, n in pairs:
        if s.count(a) != n:
            raise SystemExit(f"{name}: 「{a[:50]}」が {s.count(a)} か所（{n} か所のはず）。画面が変わったので、この道具も直してください。")
        s = s.replace(a, b)
    s = s.replace("サーバー", "この端末")
    with open(os.path.join(OUT, name), "w", encoding="utf-8", newline="\n") as f:
        f.write(s)


conv("index.html", [
    ('href="/style.css"', 'href="style.css"', 1),
    ('（実在の利用者の情報は入れないでください）', '（実在の利用者の情報は入れないでください）。入力した内容は、このブラウザの中だけに保存されます', 1),
    ('<script src="/app.js"></script>', '<script type="text/held" data-src="app.js"></script>\n<script src="boot.js"></script>', 1),
])
conv("app.js", [
    ('<img src="/api/signatures/', '<img data-api-src="/api/signatures/', 1),
    ("window.open(`/#print=", "window.open(`${location.pathname}#print=", 1),
    ("📱 スマホで署名", "📱 署名", 2),
    ("スマホ（事業所と同じWi-Fi）のカメラでQRコードを読むか、下のURLを開いて、本人とサービス管理責任者が順に指で署名します。",
     "下の「署名ページを開く」を押して、本人とサービス管理責任者が順に指で署名します。記録はこのブラウザの中だけにあるため、別の端末では開けません。スマホで署名するときは、最初からスマホでこのページを使ってください。", 1),
    ("このPCで署名ページを開く（タブレットやペン入力のとき）", "署名ページを開く", 1),
    ('<div class="url">${esc(r.url)}</div>', "", 1),
])
conv("sign.html", [
    ("<script>\n'use strict';", "<script type=\"text/held\">\n'use strict';", 1),
    ("location.pathname.split('/').pop()", "location.hash.slice(1)", 1),
    ("</body>", '<script src="boot.js"></script>\n</body>', 1),
])
shutil.copy2(os.path.join(ROOT, "public", "style.css"), OUT)
for f in ("server.py", "qrencoder.py"):
    shutil.copy2(os.path.join(ROOT, f), OUT)
for f in ("boot.js", "bridge.py"):
    shutil.copy2(os.path.join(ROOT, "web", f), OUT)
open(os.path.join(OUT, ".nojekyll"), "w").close()
print("できました:", OUT, sorted(os.listdir(OUT)))
