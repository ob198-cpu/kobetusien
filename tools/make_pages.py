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
    ("順に指で署名します。</p>", "順に指で署名します。<b>署名が終わるまで、この画面は開いたままにしてください。</b></p>", 1),
    ("iPadは、このPCと同じWi-Fiにつなぎます。</li>", "iPadは、このPCと同じWi-Fiにつなぎます。<b>署名の間は、このPCの画面を開いたままにしてください。</b></li>", 1),
])
conv("pad.html", [
    ('href="/pad-icon.png"', 'href="pad-icon.png"', 1),
    ("<script>\n'use strict';", "<script type=\"text/held\">\n'use strict';", 1),
    ("location.pathname.split('/').pop()", "location.hash.slice(1).split('~')[0]", 1),
    ("PCでこのシステムが動いているか、同じWi-Fiにつながっているかを確かめてください。", "PCでこのシステムの画面を開いたままにして、同じWi-Fiにつないでください。", 1),
    ("</body>", '<script src="boot.js"></script>\n</body>', 1),
])
conv("sign.html", [
    ("<script>\n'use strict';", "<script type=\"text/held\">\n'use strict';", 1),
    ("location.pathname.split('/').pop()", "location.hash.slice(1).split('~')[0]", 1),
    ("</body>", '<script src="boot.js"></script>\n</body>', 1),
])
for f in ("style.css", "pad-icon.png"):
    shutil.copy2(os.path.join(ROOT, "public", f), OUT)
for f in ("server.py", "qrencoder.py"):
    shutil.copy2(os.path.join(ROOT, f), OUT)
for f in ("boot.js", "bridge.py"):
    shutil.copy2(os.path.join(ROOT, "web", f), OUT)
open(os.path.join(OUT, ".nojekyll"), "w").close()
print("できました:", OUT, sorted(os.listdir(OUT)))
