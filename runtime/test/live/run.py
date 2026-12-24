#!/usr/bin/env python3
"""Starts the real Linux client, with Cinder, against a made-up Discord on this machine (server.mjs).

    run.py --phoenix DIR                     start; Ctrl+C ends it
    run.py --phoenix DIR --shot a.png --once start, wait for the server list, take a picture, end
    run.py --shot b.png                      a picture of the one that runs
    run.py --send '{"t": "TYPING_START", ...}'   a gateway event to the one that runs
    run.py --ask /state                      what the control port says

For testing Cinder offline. It never talks to Discord: the client runs in a network namespace of its own that
holds nothing but the made-up server. See README.md for the rest. Needs node 22.15+, openssl, dbus-run-session,
Xvfb, xdotool and ImageMagick's import; openbox and weston are optional.
"""
import argparse
import ctypes
import difflib
import fcntl
import glob
import json
import os
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, NoReturn

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
NAMES = ["discord.com", "discord.gg", "discordapp.com", "discordapp.net", "discord.media"]
# sites that Cinder's plugins ask. Refused like every other one, until POST /web gives them an answer
SITES = ["raw.githubusercontent.com", "cdn.jsdelivr.net", "sponsor.ajay.app", "dearrow-thumb.ajay.app", "translate-pa.googleapis.com", "manti.vendicated.dev", "api.giphy.com", "api.tenor.com", "api.listenbrainz.org", "coverartarchive.org", "musicbrainz.org", "ws.audioscrobbler.com", "api.spotify.com"]
INSIDE_PORT = 8443
VOICE_PORT = 50004          # the same number is in voice.mjs
# services behind a file, which a network namespace doesn't keep out: they look names up or open pages for a program
SERVICES = ["/run/systemd/resolve", "/run/nscd", "/run/dbus", "/run/avahi-daemon", "/run/cups", "/run/pulse"]
KEYRINGS = "/usr/share/dbus-1/services/*secrets*.service"       # a bus starts the machine's keyring by them, which asks for a new password over the login form


def fail(text) -> NoReturn:
    sys.exit(f"rig: {text}")


# ---- inside the client's network namespace -----------------------------------------------------------------------

def inside(path, command):
    """Hides the machine's services, brings the loopback up, joins 127.0.0.1:INSIDE_PORT to the server's Unix socket, and runs the command."""
    libc = ctypes.CDLL(None, use_errno=True)
    with tempfile.TemporaryDirectory(prefix="cinder-rig-") as empty:
        for place in {os.path.realpath(p) for p in [*SERVICES, f"/run/user/{os.getuid()}"] if os.path.isdir(p)}:
            if libc.mount(empty.encode(), place.encode(), None, 4096, None):      # MS_BIND
                fail(f"can't hide {place}: {os.strerror(ctypes.get_errno())}")
    for place in glob.glob(KEYRINGS):
        libc.mount(b"/dev/null", place.encode(), None, 4096, None)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        name = struct.pack("16sH14s", b"lo", 0x1 | 0x40, b"")      # IFF_UP | IFF_RUNNING
        fcntl.ioctl(s, 0x8914, name)                                # SIOCSIFFLAGS
    server = socket.create_server(("127.0.0.1", INSIDE_PORT), backlog=64)

    def copy(a, b):
        try:
            while data := a.recv(65536):
                b.sendall(data)
        except OSError:
            pass
        for s, how in ((b, socket.SHUT_WR), (a, socket.SHUT_RD)):
            try:
                s.shutdown(how)
            except OSError:
                pass

    def join(client):
        with client, socket.socket(socket.AF_UNIX) as up:
            try:
                up.connect(path)
            except OSError:
                return
            back = threading.Thread(target=copy, args=(up, client), daemon=True)
            back.start()
            copy(client, up)
            back.join()

    def serve():
        while True:
            threading.Thread(target=join, args=(server.accept()[0],), daemon=True).start()

    def voice():
        """The voice server's UDP end: says which address a packet came from (type 1, answered with 2), sends keepalives back, drops sound."""
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
            udp.bind(("127.0.0.1", VOICE_PORT))
            while True:
                data, (host, port) = udp.recvfrom(2048)
                if len(data) == 74 and data[:4] == b"\0\1\0\x46":
                    data = b"\0\2" + data[2:8] + host.encode().ljust(64, b"\0") + struct.pack(">H", port)
                elif len(data) != 8:
                    continue
                udp.sendto(data, (host, port))

    threading.Thread(target=serve, daemon=True).start()
    threading.Thread(target=voice, daemon=True).start()
    libc.prctl(47, 4, 0, 0, 0)      # PR_CAP_AMBIENT, CLEAR_ALL: what was needed for the above isn't handed on
    child = subprocess.Popen(command)
    signal.signal(signal.SIGTERM, lambda *_: child.terminate())
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    return child.wait()


# ---- outside ------------------------------------------------------------------------------------------------------

def certificates(folder):
    """A certificate authority for this folder only; the client trusts no other."""
    at = lambda name: os.path.join(folder, name)
    names = ",".join(f"DNS:{n},DNS:*.{n}" for n in NAMES) + "".join(f",DNS:{n}" for n in ["discord-attachments-uploads-prd.storage.googleapis.com", *SITES])
    if all(os.path.isfile(at(n)) for n in ("ca.pem", "cert.pem", "key.pem", "names.txt")) and time.time() - os.path.getmtime(at("cert.pem")) < 20 * 86400:
        with open(at("names.txt")) as f:
            if f.read() == names:
                return
    def openssl(*args):
        r = subprocess.run(["openssl", *args], capture_output=True, text=True)
        if r.returncode:
            fail(f"openssl: {r.stderr.strip()[-300:]}")
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30", "-subj", "/CN=Cinder test rig, not a real authority", "-keyout", at("ca.key"), "-out", at("ca.pem"),
            "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=discord.com", "-keyout", at("key.pem"), "-out", at("cert.csr"))
    with open(at("cert.ext"), "w") as f:
        f.write(f"subjectAltName={names}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n")
    openssl("x509", "-req", "-in", at("cert.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-days", "30", "-extfile", at("cert.ext"), "-out", at("cert.pem"))
    for name in ("ca.key", "cert.csr", "cert.ext"):
        os.remove(at(name))
    with open(at("names.txt"), "w") as f:
        f.write(names)


def namespace_command():
    """The words that give a program a network and mounts of its own. Tried out whole: a system can allow the namespace and nothing in it."""
    said = "there is no unshare (util-linux)"
    for words in (["unshare", "-n", "-m"], ["unshare", "-n", "-m", "--map-current-user", "--keep-caps"]) if shutil.which("unshare") else ():
        r = subprocess.run([*words, sys.executable, os.path.abspath(__file__), "--inside", "", "--", "true"], capture_output=True, text=True)
        if r.returncode == 0:
            return words
        said = (r.stderr.strip().splitlines() or ["?"])[-1]
    fail(f"no network namespace here ({said}): without one the client could reach the network, so it isn't started. "
         "Ubuntu 24.04 and newer forbid it to users: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0")


def ask(rig, path, body=None) -> Any:
    data = None if body is None else json.dumps(body).encode()
    path = urllib.parse.quote(path, safe="/?&=%+:,")   # channel=Pixel Pancake
    req = urllib.request.Request(f"http://127.0.0.1:{rig['control']}{path}", data=data)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=10) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        fail(f"{path}: {e.read().decode().strip()}")


def started(pid):
    """When a process started, in the kernel's ticks: with it a pid that was given out again isn't taken for the rig."""
    with open(f"/proc/{pid}/stat") as f:
        return f.read().rpartition(")")[2].split()[19]


def running(folder):
    try:
        with open(os.path.join(folder, "rig.json")) as f:
            rig = json.load(f)
        return rig if started(rig["pid"]) == rig["started"] else None
    except (OSError, ValueError, KeyError):
        return None


def shot(rig, path):
    r = subprocess.run(["import", "-display", rig["display"], "-window", "root", path], capture_output=True, text=True)
    if r.returncode:
        fail(f"no picture: {r.stderr.strip()}")
    print(f"rig: picture in {path}")


def display_up(display):
    return os.path.exists(f"/tmp/.X11-unix/X{display.lstrip(':').split('.')[0]}")


class Rig:
    def __init__(self, a):
        self.a = a
        self.folder = a.folder
        self.procs = []
        self.short = tempfile.mkdtemp(prefix="cinder-rig-")      # a Unix socket's path may have 107 bytes
        self.say = lambda text: print(f"rig: {text}", flush=True)

    def spawn(self, name, command, **kw) -> Any:
        out = open(os.path.join(self.folder, f"{name}.log"), "wb")
        p = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=kw.pop("stdout", out), stderr=out, start_new_session=True, **kw)
        out.close()
        self.procs.append((name, p))
        return p

    def start_server(self):
        certificates(self.folder)
        node = os.environ.get("NODE") or shutil.which("node") or fail("no node: put it in PATH or name it in $NODE")
        sock = os.path.join(self.short, "proxy")
        p = self.spawn("server-errors", [node, os.path.join(HERE, "server.mjs"), "--folder", self.folder, "--socket", sock, "--control", str(self.a.control), *(["--quiet"] if self.a.quiet else [])], stdout=subprocess.PIPE)
        line = p.stdout.readline()
        if not line:
            fail(f"the server didn't start: see {self.folder}/server-errors.log")
        return sock, json.loads(line)

    def start_display(self):
        a = self.a
        for name in [f":{n}" for n in range(200, 400)] if a.display == "auto" else [a.display]:
            if display_up(name):
                if a.display == "auto":
                    continue
                return
            p = self.spawn("xvfb", ["Xvfb", name, "-screen", "0", f"{a.size}x24", "-nolisten", "tcp"])
            self.wait(lambda: display_up(name) or p.poll() is not None, 10, "Xvfb didn't start")
            time.sleep(0.3)
            if p.poll() is None:        # (else another rig took the number in between)
                a.display = name
                break
        if a.display == "auto" or self.procs[-1][1].poll() is not None:
            fail(f"Xvfb didn't start: see {self.folder}/xvfb.log")
        if shutil.which("openbox"):
            self.spawn("openbox", ["openbox"], env=dict(self.env, DISPLAY=a.display))

    def wait(self, ready, secs, text):
        end = time.time() + secs
        while not ready():
            if time.time() > end:
                fail(text)
            time.sleep(0.1)

    def environment(self):
        a, f = self.a, self.folder
        home, run = os.path.join(f, "home"), os.path.join(f, "run")
        os.makedirs(home, exist_ok=True)
        os.makedirs(run, mode=0o700, exist_ok=True)
        os.chmod(run, 0o700)
        # a short list, so nothing of the developer's own (keys, proxies, folders) reaches the client
        keep = {k: v for k, v in os.environ.items() if k in ("PATH", "LANG", "LC_ALL", "TZ", "USER", "LOGNAME", "RUST_LOG", "RUST_BACKTRACE") or k.startswith(("CINDER_", "DISCORD_DESKTOP_"))}
        proxy = f"http://127.0.0.1:{INSIDE_PORT}"
        return {"LANG": "C.UTF-8", **keep, "HOME": home, "XDG_RUNTIME_DIR": run, "SSL_CERT_FILE": os.path.join(f, "ca.pem"), "CURL_CA_BUNDLE": os.path.join(f, "ca.pem"), "SSL_CERT_DIR": run,
                "HTTPS_PROXY": proxy, "https_proxy": proxy, "HTTP_PROXY": proxy, "http_proxy": proxy, "ALL_PROXY": proxy,
                "BROWSER": "/bin/true",    # (xdg-open's: a page that the client opens would lie over it and get its keys)
                "LIBGL_ALWAYS_SOFTWARE": "1", "LIBDISCORD_FAKE_AUDIO": "1", "CINDER_DATA_DIR": os.path.join(home, ".local", "share", "cinder"),
                **dict(e.split("=", 1) for e in a.env)}

    def cinder_settings(self):
        a = self.a
        root = self.env["CINDER_DATA_DIR"]
        path = os.path.join(root, "settings.json")
        if not a.plugins and not a.settings:
            return
        try:
            with open(path) as f:
                s = json.load(f)
        except (OSError, ValueError):
            s = {}
        if a.settings:
            try:
                with open(a.settings) as f:
                    over = dict(json.load(f))
            except (OSError, ValueError, TypeError) as e:
                fail(f"can't use --settings {a.settings}: {e}")
            for k, v in over.items():
                s[k] = {**s[k], **v} if isinstance(v, dict) and isinstance(s.get(k), dict) else v
        known = self.plugin_names() if a.plugins else set()
        for name in filter(None, (a.plugins or "").split(",")):
            on, name = not name.startswith("-"), name.lstrip("-")
            if name not in known:
                near = difflib.get_close_matches(name.lower(), {k.lower(): k for k in known}, 1)
                self.say(f"no plugin {name} in {a.repo}" + "".join(f", did you mean {k}?" for k in known if k.lower() in near) + " (it is switched all the same, for a user plugin)")
            s.setdefault("plugins", {}).setdefault(name, {})["enabled"] = on
        os.makedirs(root, mode=0o700, exist_ok=True)
        with open(path, "w") as f:
            json.dump(s, f, indent=2)

    def plugin_names(self):
        names = set()
        for path in glob.glob(os.path.join(self.a.repo, "runtime", "plugins", "*", "index.ts*")):
            with open(path, encoding="utf-8") as f:
                names.update(re.findall(r'definePlugin\(\{\s*name: "([^"]+)"', f.read()))
        return names

    def client(self, sock):
        a = self.a
        binary = next((p for p in (a.phoenix, os.path.join(a.phoenix, "bin", "discord-phoenix"), os.path.join(a.phoenix, "discord-phoenix")) if os.path.isfile(p)), None) or fail(f"no Phoenix in {a.phoenix}")
        env = dict(self.env)
        if a.wayland:
            # the whole display is one window: the client fills it, so a point on the display is a point in the client
            weston = ["weston", "--backend=x11-backend.so", "--shell=kiosk-shell.so", "--fullscreen", "--socket=rig", "--idle-time=0", *(f"--{k}={v}" for k, v in zip(("width", "height"), self.window(lambda x, y, w, h: (w, h))))]
            self.spawn("weston", weston, env=dict(self.env, DISPLAY=a.display))
            self.wait(lambda: os.path.exists(os.path.join(env["XDG_RUNTIME_DIR"], "rig")), 10, "weston didn't start")
            env["WAYLAND_DISPLAY"] = "rig"
            env["XDG_SESSION_TYPE"] = "wayland"
        else:
            env["DISPLAY"] = a.display
            env["XDG_SESSION_TYPE"] = "x11"
        if a.open != "friends" and not a.args:
            world = ask(self.rig, "/world")
            places = {name: f"{g['id']}/{id}" for g in reversed(world["guilds"]) for name, id in g["channels"].items()}
            places.update({d["with"][0]: f"@me/{d['id']}" for d in world["dms"] if len(d["with"]) == 1})
            place = places.get(a.open) or fail(f"no channel {a.open}: there are {', '.join(places)}")
            a.args = [f"discord://-/channels/{place}"]
        if a.installed:
            command = [os.path.join(env["HOME"], ".local", "bin", "cinder"), "--", *a.args]
        elif a.cinder:
            command = [sys.executable, os.path.join(a.repo, "patcher", "linux.py"), "--phoenix", binary, "--runtime", os.path.abspath(a.runtime or os.path.join(a.repo, "runtime", "out", "libcinder.so")), "--", *a.args]
        else:
            command = [binary, *a.args]
        # its password is no secret: it guards the made-up token in this folder
        keyring = "printf rig | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1; " if a.keyring else ""
        command = ["sh", "-c", keyring + 'date +%s%3N > "$0"; exec "$@"', os.path.join(self.folder, "started"), *command]     # (when it began: bench.py)
        return self.spawn("client", [*self.net, sys.executable, os.path.abspath(__file__), "--inside", sock, "--", "dbus-run-session", "--", *command], env=env, cwd=env["HOME"])

    def sign_in(self):
        """Fills in the login form. The client keeps no session here (there is no keyring), so this is once per start."""
        with open(os.path.join(self.folder, "client.log"), "rb") as f:
            if b"first screen (login)" not in f.read():
                return
        time.sleep(1)
        # the name field, in both shapes the form has (with and without its "Go back")
        field = self.window(lambda x, y, w, h: (x + w // 2 - 152, y + h // 2 - 31))
        if not field:
            return
        self.xdotool("mousemove", *field, "click", "1")
        for text in ("rig.tester@example.invalid", "any password will do"):
            self.xdotool("key", "ctrl+a")
            self.xdotool("type", "--delay", "8", text)
            self.xdotool("key", "Tab" if "@" in text else "Return")
            time.sleep(0.2)

    def close_notice(self):
        """The client says in a red bar that there is no keyring, and in a green one over it that we were in a voice channel.
        They would move everything on every picture. True: there was one, and it got its click."""
        at = self.window(lambda x, y, w, h: (x + w - 60, y + 51))
        r = at and subprocess.run(["import", "-display", self.a.display, "-window", "root", "-crop", f"1x1+{at[0]}+{at[1]}", "-depth", "8", "rgb:-"], capture_output=True).stdout
        if not r or len(r) != 3 or not (r[0] > 80 and max(r[1], r[2]) < 60 or r[1] > 50 and max(r[0], r[2]) < 45):
            return False
        self.xdotool("mousemove", str(int(at[0]) + 33), at[1], "click", "1", "mousemove", *self.window(lambda x, y, w, h: (x + w // 2, y + 12)))
        return True

    def xdotool(self, *args):
        return subprocess.run(["xdotool", *args], env=dict(self.env, DISPLAY=self.a.display), capture_output=True, text=True).stdout

    def window(self, point) -> Any:
        """A point of the client's window, on the display; None without a window."""
        if self.a.wayland:
            return [str(n) for n in point(0, 0, *(int(n) for n in self.xdotool("getdisplaygeometry").split()))]
        ids = self.xdotool("search", "--onlyvisible", "--name", "^(Discord|.* [|-] Discord|Discord [|-] .*)$").split()
        at = dict(line.split("=") for line in self.xdotool("getwindowgeometry", "--shell", ids[-1]).split() if "=" in line) if ids else {}
        return [str(n) for n in point(*(int(at[k]) for k in ("X", "Y", "WIDTH", "HEIGHT")))] if "HEIGHT" in at else None

    def main(self):
        a = self.a
        os.makedirs(self.folder, mode=0o700, exist_ok=True)
        if os.stat(self.folder).st_uid != os.getuid():
            fail(f"{self.folder} belongs to somebody else: use another --folder")
        self.net = namespace_command()
        self.env = self.environment()
        self.start_display()
        sock, ports = self.start_server()
        if a.cinder:
            self.cinder_settings()
        self.rig = {"pid": os.getpid(), "started": started(os.getpid()), "display": a.display, "control": ports["control"], "folder": self.folder, "home": self.env["HOME"]}
        with open(os.path.join(self.folder, "rig.json"), "w") as f:
            json.dump(self.rig, f)
        client = self.client(sock)
        self.say(f"display {a.display}, control http://127.0.0.1:{ports['control']}, folder {self.folder}")
        begun, told, out, tried, notice, closed = time.time(), False, a.shot, 0, 0, 0
        while client.poll() is None:
            time.sleep(0.25)
            if not told and not a.login and time.time() - tried > 4 and not any(p["path"].endswith("/auth/login") for p in ask(self.rig, "/requests?path=/auth/login")):
                self.sign_in()
                tried = time.time()
            if not told and ask(self.rig, "/state")["loggedIn"]:
                told, begun = True, time.time()
                self.say("the client is logged in")
                notice = 0 if a.keep_notices else time.time() + 1
            if told and notice and time.time() > notice:
                closed += self.close_notice()
                notice = 0 if closed > 3 or time.time() - begun > 20 else time.time() + 1       # (a click can miss, and one can lie over another)
            if told and out and time.time() - begun > a.wait:
                shot(self.rig, out)
                out = None
                if a.once:
                    break
            if a.secs and time.time() - begun > a.secs or a.once and not told and time.time() - begun > 90:
                if not told:
                    self.say("the client never logged in")
                break
        code = client.poll()
        if code is not None:
            with open(os.path.join(self.folder, "client.log"), encoding="utf-8", errors="replace") as f:
                last = "".join(f"\n    {line.rstrip()[:300]}" for line in f.readlines()[-4:])
            self.say(f"the client ended with {code}: see {self.folder}/client.log{last}")
        missing = ask(self.rig, "/state")["missing"]
        if missing:
            self.say(f"asked for and not here ({len(missing)}): " + "; ".join(missing[:12]))
        return 0 if told else 1

    def end(self):
        for name, p in reversed(self.procs):
            if p.poll() is None:
                try:
                    os.killpg(p.pid, signal.SIGTERM)       # (its own group: only what this run started)
                    p.wait(5)
                except (OSError, subprocess.TimeoutExpired):
                    pass
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except OSError:
                pass
            p.wait()
        shutil.rmtree(self.short, ignore_errors=True)
        try:
            os.remove(os.path.join(self.folder, "rig.json"))
        except OSError:
            pass


def main():
    if sys.argv[1:2] == ["--inside"]:
        return inside(sys.argv[2], sys.argv[4:])
    ap = argparse.ArgumentParser(formatter_class=argparse.RawDescriptionHelpFormatter, description=__doc__)
    ap.add_argument("--phoenix", help="the Phoenix folder or its executable; without it the options act on the rig that runs in --folder")
    ap.add_argument("--folder", default=os.path.join(tempfile.gettempdir(), f"cinder-live-{os.getuid()}"), help="everything of this run: home, logs, certificates. One rig per folder")
    ap.add_argument("--display", default="auto", help="the X display, such as :91. Started (Xvfb) if it isn't there; default: a free one from :200")
    ap.add_argument("--size", default="1400x900", help="of a started display")
    ap.add_argument("--wayland", action="store_true", help="the client in weston, which fills the display")
    ap.add_argument("--control", type=int, default=0, help="the control port; default: any free one, see rig.json")
    ap.add_argument("--no-cinder", dest="cinder", action="store_false", help="Discord alone")
    ap.add_argument("--installed", action="store_true", help="start the Cinder that linux.py --install put into the folder's home, by its launcher")
    ap.add_argument("--keyring", action="store_true", help="with a keyring (needs gnome-keyring), so the login is kept in the folder")
    ap.add_argument("--repo", default=REPO, help="the Cinder checkout to run; default: this one")
    ap.add_argument("--runtime", help="default: the checkout's runtime/out/libcinder.so")
    ap.add_argument("--open", default="general", metavar="CHANNEL", help="what to open first: a channel's or friend's name, or friends")
    ap.add_argument("--plugins", metavar="A,-B", help="plugins to switch on, and off with a minus; kept in the folder's settings.json")
    ap.add_argument("--settings", metavar="FILE", help="a settings.json to put over the folder's")
    ap.add_argument("--env", action="append", default=[], metavar="NAME=VALUE", help="for the client")
    ap.add_argument("--login", action="store_true", help="stay at the login form (any name and password work) instead of filling it in")
    ap.add_argument("--quiet", action="store_true", help="nobody types or writes on their own")
    ap.add_argument("--keep-notices", action="store_true", help="don't close the bars at the top after the login (Cinder's look like Discord's)")
    ap.add_argument("--shot", metavar="FILE", help="a picture of the display")
    ap.add_argument("--wait", type=float, default=8, help="seconds between the login and --shot")
    ap.add_argument("--once", action="store_true", help="end after --shot")
    ap.add_argument("--secs", type=float, help="end this long after the login")
    ap.add_argument("--send", metavar="JSON", help="{\"t\": EVENT, \"d\": {...}} to the rig that runs")
    ap.add_argument("--ask", metavar="PATH", help="a control path of the rig that runs, with --body a POST")
    ap.add_argument("--body", metavar="JSON")
    ap.add_argument("--stop", action="store_true", help="end the rig that runs in --folder")
    ap.add_argument("args", nargs="*", help="for the client, after --")
    a = ap.parse_args()
    a.folder = os.path.abspath(a.folder)
    rig = running(a.folder)
    if not a.phoenix:
        if not rig:
            fail(f"nothing runs in {a.folder}: start it with --phoenix DIR")
        if a.send:
            print(json.dumps(ask(rig, "/event", json.loads(a.send))))
        if a.ask:
            print(json.dumps(ask(rig, a.ask, None if a.body is None else json.loads(a.body)), indent=1, ensure_ascii=False))
        if a.shot:
            shot(rig, a.shot)
        if a.stop:
            os.kill(rig["pid"], signal.SIGTERM)
            end = time.time() + 20
            while running(a.folder) and time.time() < end:
                time.sleep(0.1)
        return 0
    if rig:
        fail(f"one already runs in {a.folder} (pid {rig['pid']}): --stop it or use another --folder")
    r = Rig(a)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        return r.main()
    except KeyboardInterrupt:
        return 0
    finally:
        r.end()


if __name__ == "__main__":
    sys.exit(main())
