# -*- coding: utf-8 -*-
"""ブラウザの中で server.py を呼ぶための橋渡し（boot.js から実行。BASE_URL は boot.js が入れる）"""
import io, json, os, sys
from types import SimpleNamespace

os.environ["KSK_DATA_DIR"] = "/data"
os.environ["KSK_QUIET"] = "1"
sys.path.insert(0, "/app")
import server
from pyodide.ffi import to_js


def close_db():
    if server._db is not None:
        server._db.close()
        server._db = None


def open_db():
    server.db().execute("PRAGMA journal_mode=DELETE")  # 1つのファイルだけを保存すれば済むようにする
    server.seed()


_create = server.create_sign_request


def create_sign_request(body, port, **k):
    r = _create(body, port, **k)
    url = f"{BASE_URL}sign.html#{r['url'].rsplit('/', 1)[1]}"
    return {**r, "url": url, "local_url": url, "qr": None}  # スマホ用のURLとQRコードは boot.js が付ける


_pad = server.create_pad


def create_pad(port):
    r = _pad(port)
    url = f"{BASE_URL}pad.html#{r['url'].rsplit('/', 1)[1]}"
    return {**r, "url": url, "local_url": url, "qr": None}


server.create_pad = create_pad


def make_qr(url):
    return json.dumps(server.qr_matrix(url))


server.create_sign_request = create_sign_request
server.lan_ip = lambda: "localhost"  # ブラウザの中では調べられない（通信もしない）


class Call(server.Handler):
    def __init__(self, method, path, body, agent):  # 通信はしないので、元の初期化は呼ばない
        self.command, self.path = method, path
        self.headers = {"Content-Length": str(len(body)), "User-Agent": agent}
        self.rfile, self.wfile = io.BytesIO(body), io.BytesIO()
        self.client_address = ("127.0.0.1", 0)
        self.server = SimpleNamespace(server_address=("127.0.0.1", 0))
        self.out = (500, "application/json", b"{}")

    def send_bytes(self, status, body, ctype, extra=None):
        self.out = (status, ctype, body)


def call(method, path, body, agent):
    h = Call(method, path, body.to_bytes(), agent)
    h.handle_any(method)
    return to_js(list(h.out))
