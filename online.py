# -*- coding: utf-8 -*-
"""試験版を一時的にインターネットで見られるようにする（架空データ専用・ログインなし）
    python online.py
データは data_online に分ける。普段の data は開かない。この画面を閉じると公開も終わる。
"""
import glob, os, re, shutil, subprocess, sys, threading, time, urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(BASE, "data_online")
os.environ["KSK_DATA_DIR"] = DATA  # server を読み込む前に決める
os.environ["KSK_QUIET"] = "1"
import server

PORT = 8931
URL_FILE = os.path.join(DATA, "url.txt")
LOG_FILE = os.path.join(DATA, "online.log")
base_url = None


class OnlineHandler(server.Handler):
    def send_bytes(self, status, body, ctype, extra=None):
        super().send_bytes(status, body, ctype, {**(extra or {}), "X-Robots-Tag": "noindex, nofollow"})


_create = server.create_sign_request


def create_sign_request(body, port, **k):
    r = _create(body, port, **k)
    url = f"{base_url or f'http://localhost:{port}'}/s/{r['url'].rsplit('/', 1)[1]}"
    return {**r, "url": url, "local_url": url, "qr": server.qr_matrix(url)}


server.create_sign_request = create_sign_request
_pad = server.create_pad


def create_pad(port):
    r = _pad(port)
    url = f"{base_url or f'http://localhost:{port}'}/pad/{r['url'].rsplit('/', 1)[1]}"
    return {**r, "url": url, "local_url": url, "qr": server.qr_matrix(url)}


server.create_pad = create_pad


def find_cloudflared():
    p = shutil.which("cloudflared")
    if p:
        return p
    hits = glob.glob(os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WinGet", "Packages", "Cloudflare.cloudflared_*", "cloudflared.exe"))
    return hits[0] if hits else None


def log(msg):
    line = f"{server.now_ts()} {msg}"
    print(line, flush=True)
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def reachable(url):
    """外のURLを通って、この試験版まで届くか。"""
    try:
        req = urllib.request.Request(url + "/api/state", headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status == 200
    except Exception:
        return False


def watch(p, url):
    """3分続けて届かなければ、公開の道具を止めてつなぎ直させる。"""
    time.sleep(60)  # 出したばかりのURLは、まだ引けないことがある
    bad = 0
    while p.poll() is None:
        bad = 0 if reachable(url) else bad + 1
        if bad >= 3:
            log("URLが開けなくなっています。")
            p.terminate()
            return
        time.sleep(60)


def run_tunnel(exe):
    global base_url
    base_url = None
    p = subprocess.Popen([exe, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"http://127.0.0.1:{PORT}"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    try:
        for line in p.stderr:
            m = re.search(r"https://[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com", line)
            if m and not base_url:
                base_url = m.group(0)
                with open(URL_FILE, "w", encoding="utf-8") as f:
                    f.write(base_url)
                log(f"公開中のURL: {base_url}/")
                print("URLを知っている人は、だれでも見て書き込めます。実在の方の情報は入れないでください。\nこの画面を閉じると公開が終わります。", flush=True)
                threading.Thread(target=watch, args=(p, base_url), daemon=True).start()
            elif " ERR " in line:
                log(line.rstrip())
    finally:
        p.terminate()
        base_url = None
        if os.path.exists(URL_FILE):
            os.remove(URL_FILE)


def main():
    exe = find_cloudflared()
    if not exe:
        sys.exit("cloudflared が見つかりません。")
    server.db()
    server.seed()
    if os.path.exists(URL_FILE):
        os.remove(URL_FILE)  # 前回の、もう使えないURL
    try:
        srv = server.Server(("127.0.0.1", PORT), OnlineHandler)
    except OSError:
        sys.exit(f"起動できませんでした。すでに公開中か、ポート {PORT} が使われています。")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print("公開の準備をしています…", flush=True)
    try:
        while True:  # 切れたら、つなぎ直す（URLは新しくなる）
            run_tunnel(exe)
            log("つながりが切れました。10秒後につなぎ直します。")
            time.sleep(10)
    except KeyboardInterrupt:
        pass
    finally:
        srv.shutdown()
    print("公開を終わりました。")


if __name__ == "__main__":
    main()
