"""The internet of the distribution tests: https for Cinder's and Discord's servers, from the folder prepare.py made.

  python3 server.py WWW CERTIFICATE STATE      in the container, as root, on port 443 of 127.0.0.1

/etc/hosts sends the three names here, so the installer and the launcher run without any change. STATE/online names the
release that is the newest just now; STATE/asked gets a line for every request.
"""
import http.server
import os
import ssl
import sys
import time

WWW, CERTIFICATE, STATE = sys.argv[1:4]


def file_for(host, path):
    with open(os.path.join(STATE, "online"), encoding="utf-8") as f:
        online = f.read().strip()
    parts = [p for p in path.split("/") if p not in ("", ".", "..")]
    if host == "cinder.inimi.dev" and parts[:2] == ["dl", "linux"]:     # (/dl itself is for Windows and macOS)
        return os.path.join(WWW, "dl", online, *parts[2:])
    if host == "discord.com" and "channel=stable" in path:
        return os.path.join(WWW, "api", online + ".json")
    if host == "stable.dl2.discordapp.net" and parts[-1:] == ["full.distro"]:
        return os.path.join(WWW, "discord", *parts[-2:])
    return ""      # (a patch map, for example: there is none)


class Handler(http.server.BaseHTTPRequestHandler):
    def answer(self, body):
        host = self.headers.get("Host", "").split(":")[0]
        path = file_for(host, self.path)
        there = os.path.isfile(path)
        with open(os.path.join(STATE, "asked"), "a", encoding="utf-8") as f:
            f.write(f"{200 if there else 404} {host}{self.path}\n")
        self.send_response(200 if there else 404)
        self.send_header("Content-Length", str(os.path.getsize(path) if there else 0))
        self.end_headers()
        if there and body:
            with open(path, "rb") as f:
                data = f.read()
            # (the last byte later, as after a real way through a network: the wget of Ubuntu 22.04 crashes after a file that
            # took no time at all, when it writes down how fast that was)
            self.wfile.write(data[:-1])
            time.sleep(0.1)
            self.wfile.write(data[-1:])

    def do_GET(self):
        self.answer(True)

    def do_HEAD(self):
        self.answer(False)

    def log_message(self, format, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 443), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.minimum_version = ssl.TLSVersion.TLSv1_2
context.load_cert_chain(CERTIFICATE)
server.socket = context.wrap_socket(server.socket, server_side=True)
with open(os.path.join(STATE, "ready"), "w", encoding="utf-8"):
    pass
server.serve_forever()
