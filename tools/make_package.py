# -*- coding: utf-8 -*-
"""配布用のZIPを作る（Python本体を同梱し、受け取る側のインストールを不要にする）
    python tools/make_package.py 出力フォルダ
"""
import os, shutil, sys, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.abspath(sys.argv[1])
NAME = "個別支援計画_書類管理_試験版"
DST = os.path.join(OUT, NAME)
PY = sys.base_prefix
if os.path.exists(DST):
    raise SystemExit(f"すでにあります。中を確かめて、別の出力フォルダを指定してください: {DST}")

os.makedirs(DST)
for f in ("server.py", "qrencoder.py", "start.bat"):
    shutil.copy2(os.path.join(ROOT, f), DST)
for d in ("public", "見本ファイル"):
    shutil.copytree(os.path.join(ROOT, d), os.path.join(DST, d))
for f in ("使い方.pdf", "確認表.pdf"):
    p = os.path.join(ROOT, "docs", f)
    if os.path.exists(p):
        shutil.copy2(p, DST)
    else:
        print("※まだ無い:", f)

rt = os.path.join(DST, "runtime")
os.makedirs(os.path.join(rt, "DLLs"))
for f in ("python.exe", "python3.dll", "python311.dll", "vcruntime140.dll", "vcruntime140_1.dll", "LICENSE.txt"):
    shutil.copy2(os.path.join(PY, f), rt)
for f in ("_socket.pyd", "select.pyd", "_sqlite3.pyd", "sqlite3.dll", "_hashlib.pyd", "libcrypto-3.dll", "_uuid.pyd",
          "unicodedata.pyd", "_bz2.pyd", "_lzma.pyd", "_ctypes.pyd", "libffi-8.dll"):
    shutil.copy2(os.path.join(PY, "DLLs", f), os.path.join(rt, "DLLs"))
SKIP = {"test", "tests", "site-packages", "tkinter", "idlelib", "ensurepip", "lib2to3", "turtledemo", "__pycache__", "msilib", "venv"}
shutil.copytree(os.path.join(PY, "Lib"), os.path.join(rt, "Lib"),
                ignore=lambda d, names: [n for n in names if n in SKIP])
# このPCや相手のPCに入っている別のPythonの影響を受けないようにする
with open(os.path.join(rt, "python311._pth"), "w", encoding="utf-8", newline="\r\n") as f:
    f.write("Lib\nDLLs\n..\n")

z = os.path.join(OUT, NAME + ".zip")
with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
    for base, _, files in os.walk(DST):
        for f in files:
            full = os.path.join(base, f)
            zf.write(full, os.path.relpath(full, OUT))
print("ZIP:", z, os.path.getsize(z) // 1024 // 1024, "MB")
