"""A Discord build ends 14 days after it was made (patcher/linux_discord.py): the warning, the new build and the way
back. The packages come from a server in this process, are made up here and hold a few bytes; the scanner, the windows
and the notifications are stand-ins, and everything is in a temp folder. Linux only.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_discord.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, errno, hashlib, http.server, io, json, os, re, runpy, shutil, stat, subprocess, sys, tarfile, tempfile, threading, time, typing, unittest
import urllib.error
from unittest import mock

if not sys.platform.startswith("linux"):
    raise unittest.SkipTest("Linux")

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import cinder_symbols  # noqa: E402
import linux  # noqa: E402
import linux_discord as LD  # noqa: E402

U, DAY = LD.U, 86400
NOW = 1_800_000_000
OLD, NEW, NEWER = "2.0.100", "2.0.200", "2.0.300"
COMMIT = "c0d81041bf775f11344619a0a49b349730ca8673"
GOOD = {"version": "linux-x", "symbols": {n: {"rva": 1} for n in cinder_symbols.required("l")}, "fields": {}}


def program(version, built, how=b"\x7fELF"):
    """A made-up Discord: what its build leaves in it, on a program that may really run."""
    text = f"\0discord-desktop-phoenix@2.0.20270101000000.{version.split('.')[-1]}+g{COMMIT[:7]}{built + 1260}000{COMMIT}{built}07e15621\0"
    return how + text.encode()


def package(binary, extra=(), cut=0):
    """Discord's .distro, a tar here: the tests' decoder is `cat`."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as t:
        for name, data in [("files/discord-packaging.json", b'{"version": 2, "runtime_executable": "bin/discord-phoenix"}'),
                           ("files/bin/discord-phoenix", binary), ("files/share/x", b"x" * 5000), ("other", b"not Discord's")]:
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), 0o4777
            t.addfile(info, io.BytesIO(data))
        for info in extra:
            t.addfile(info)
    return out.getvalue()[:-cut or None]


class Server(http.server.ThreadingHTTPServer):
    """Discord's feed and package server."""
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server_port}"
        self.files, self.latest, self.asked, self.agents = {}, {}, [], []
        self.stop_after: typing.Optional[int] = None
        self.no_ranges = False
        self.answer: typing.Optional[bytes] = None
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def offer(self, version, data, channel="stable", latest=True, sha=None):
        path = f"/distro/phoenix/{channel}/linux/x64/{version}/full.distro"
        self.files[path] = data
        entry = {"url": self.url + path, "sha256": sha or hashlib.sha256(data).hexdigest(), "size": len(data)}
        if latest:
            self.latest[channel] = {"host_version": [int(x) for x in version.split(".")], "package_sha256": entry["sha256"], "url": entry["url"]}
        return entry


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        s, path = typing.cast(Server, self.server), self.path.partition("?")[0]
        start = 0 if s.no_ranges else int((re.fullmatch(r"bytes=(\d+)-", self.headers.get("Range") or "") or [0, 0])[1])
        s.asked.append((path, start))
        s.agents.append(self.headers.get("User-Agent"))
        if path == "/latest":
            channel = self.path.partition("channel=")[2].partition("&")[0]
            data = s.answer if s.answer is not None else json.dumps({"full": s.latest.get(channel)}).encode()
        elif path in s.files:
            data = s.files[path]
        else:
            self.send_error(404)
            return
        if start >= len(data) > 0:
            self.send_error(416)
            return
        self.send_response(206 if start else 200)
        self.send_header("Content-Length", str(len(data) - start))
        self.end_headers()
        self.wfile.write(data[start:s.stop_after] if path != "/latest" else data)


class Home:
    def __init__(self, t, server, mode="notify", left=2.0, own=True, compat=None, cinder="1.0.0"):
        self.t, self.server, self.root = t, server, os.path.join(t, "data")
        self.folder = os.path.join(t, "opt", "cinder-phoenix")
        self.binary = os.path.join(self.folder, "bin", "discord-phoenix")
        self.built = int(NOW + left * DAY) - LD.LIFE
        self.put("opt/cinder-phoenix/discord-packaging.json", '{"version": 2, "runtime_executable": "bin/discord-phoenix"}')
        self.put("opt/cinder-phoenix/bin/discord-phoenix", program(OLD, self.built), 0o755)
        if own:
            self.put("opt/cinder-phoenix/.cinder-phoenix", f"{OLD}\nstable\n")
        os.makedirs(os.path.join(self.root, "runtime"), mode=0o700)
        os.chmod(self.root, 0o700)
        self.put("data/app/VERSION", cinder + "+abc\n")
        self.put("data/app/libcinder.so", "runtime")
        self.put("data/install.conf", f"phoenix_owned={self.folder if own else ''}\nchannel=stable\ndiscord_build={OLD}\nskipped=\n")
        linux.save_conf(self.root, {"phoenix": self.binary, "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"), "version": cinder,
                                    "runtime": os.path.join(self.root, "app", "libcinder.so"), "desktop_id": "none",
                                    "launcher": os.path.join(t, "bin", "cinder")})
        if mode is not None:
            self.mode(mode)
        self.compat(compat or {})
        self.said, self.questions, self.maps, self.scans = [], [], {}, []
        self.answer: typing.Optional[bool] = True
        self.now = NOW

    def put(self, name, data, mode=0o644):
        path = os.path.join(self.t, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data if isinstance(data, bytes) else data.encode())
        os.chmod(path, mode)
        return path

    def mode(self, mode):
        U.write_json(os.path.join(self.root, "launcher.json"), {"updates": mode})

    def compat(self, builds, unlisted="try"):
        U.write_json(os.path.join(self.root, "update.json"), {"discord": {"unlisted": unlisted, "builds": builds}})

    def scan(self, scanner, phoenix, sha, report):
        self.scans.append(phoenix)
        with open(phoenix, "rb") as f:
            text = f.read()
        for version, result in self.maps.items():
            if f".{version.split('.')[-1]}+g".encode() in text:
                if isinstance(result, BaseException):
                    raise result
                return result
        return GOOD, [], []

    def ask(self, title, body, yes):
        self.questions.append((title, body))
        return self.answer

    def look(self, **kw):
        return LD.refresh(self.root, linux, now=self.now, say=lambda *a: self.said.append(a), question=self.ask, **kw)

    def start(self):
        return LD.start(self.root, linux, now=self.now, say=lambda *a: self.said.append(a))

    @property
    def state(self):
        return LD.load(self.root)

    def here(self, folder=None):
        found = LD.marker(folder or self.folder)
        with open(os.path.join(folder or self.folder, "bin", "discord-phoenix"), "rb") as f:
            assert found is None or f".{found[0].split('.')[-1]}+g".encode() in f.read()   # (marker and app belong together)
        return found and found[0]

    def beside(self):
        return sorted(n for n in os.listdir(os.path.dirname(self.folder)) if n != "cinder-phoenix")


@contextlib.contextmanager
def home(**kw):
    server = Server()
    with tempfile.TemporaryDirectory(prefix="cinder-it's-") as t, \
            mock.patch.object(LD, "API", server.url + "/latest"), \
            mock.patch.object(LD, "PACKAGE", re.compile(re.escape(server.url) + r"/distro/phoenix/[A-Za-z0-9._/-]+")), \
            mock.patch.object(LD, "decoder", lambda folder: ["cat"]), \
            mock.patch.object(linux, "scanner_binary", lambda env=True: "/bin/sh"), \
            mock.patch.object(linux, "require_scanner", lambda conf=None: "/bin/sh"), \
            mock.patch.object(linux, "signed_map", lambda *a, **k: None), \
            mock.patch.object(linux, "runtime_load_problem", lambda so: None), \
            mock.patch.object(linux, "notify", lambda *a: None), \
            mock.patch.object(LD, "LET_START", 0), \
            contextlib.redirect_stderr(io.StringIO()):
        h = Home(t, server, **kw)
        try:
            with mock.patch.object(linux, "run_scanner", h.scan):
                yield h
        finally:
            server.shutdown()
            server.server_close()


def fresh(version, **kw):
    """A package of a build made yesterday."""
    return package(program(version, NOW - DAY), **kw)


# ---------------------------------------------------------------- when it ends

def test_the_end_comes_from_the_builds_own_date():
    with tempfile.TemporaryDirectory() as t:
        def end(text):
            path = os.path.join(t, "x")
            with open(path, "wb") as f:
                f.write(b"\x7fELF " + text + b" more")
            return LD.build_time(path)
        name = b"discord-desktop-phoenix@2.0.20261217224052.105+gc0d8104" + b"1797554194830" + COMMIT.encode()
        assert end(name + b"179755293407e15621c12fdenv") == 1797552934            # as 2.0.101989 has it
        assert end(name + b"env -dev.20261218001534.gc0d8104 ") == 1797552934      # the same date as text
        assert end(name + b"env -dev.20261218001534.g1234567 ") is None            # somebody else's
        old = b"discord-desktop-phoenix@0.1.0-dev.20261214150924.g881f4ee+integrated1797261671055881f4eef2ffeddae6182ca24385ae200c7ea08191797260964"
        assert end(old) == 1797260964
        assert end(b"discord-desktop-phoenix@2.0.20261217224052.105+gc0d8104") is None and end(b"") is None


def test_the_date_is_read_once_per_file():
    with home() as h:
        st = {}
        assert LD.end_of(h.binary, st) == NOW + 2 * DAY
        with mock.patch.object(LD, "build_time", side_effect=AssertionError):
            assert LD.end_of(h.binary, st) == NOW + 2 * DAY
        os.utime(h.put("opt/cinder-phoenix/bin/discord-phoenix", program(NEW, NOW), 0o755), (NOW, NOW))     # (its size is the same)
        assert LD.end_of(h.binary, st) == NOW + LD.LIFE


def test_a_discord_in_discords_own_install_never_ends():
    for folder, ends in (("discord/phoenix-2.0.100", False), ("DiscordPTB/phoenix-2.0.100", False), ("discordcanary/phoenix-2.0.100", False),
                         ("discord/phoenix", True), ("discorddevelopment/phoenix-2.0.100", True), ("mydiscord/phoenix-2.0.100", True)):
        for left in (2, -1):
            with home(own=False, left=left) as h, mock.patch.object(LD.time, "time", lambda: NOW), \
                    mock.patch.object(linux, "PHOENIX_LOG", os.path.join(h.t, "log")):
                there = h.put(f"config/{folder}/bin/discord-phoenix", program(OLD, h.built), 0o755)
                h.put("log", '{"step":"logging"} This build has expired')     # (every copy writes into the same log)
                linux.save_conf(h.root, {**linux.load_conf(h.root), "phoenix": there})
                assert LD.end_of(there, {}) == (NOW + left * DAY if ends else None), folder
                h.look()
                text = said_by(linux.status, h.root) + said_by(linux.doctor, h.root)
                assert bool(h.said) == ends and any(w in text.lower() for w in ("works until", "ended", "expired")) == ends, (folder, text)
                assert os.path.exists(os.path.join(h.root, "runtime", LD.END)) == ends


# ---------------------------------------------------------------- the three modes

def test_notify_asks_before_it_downloads():
    with home() as h:
        h.server.offer(NEW, fresh(NEW))
        h.answer = False
        assert h.look() == 0
        (title, body), = h.questions
        assert title == "Discord stops connecting in 2 days" and NEW in body and "wasn't tested" in body
        assert [p for p, _ in h.server.asked] == ["/latest"] and h.beside() == [] and h.start() == 0 and h.here() == OLD
        h.look()                                    # not again at the next look,
        h.now += 21 * 3600
        h.look()                                    # but on the next day
        assert len(h.questions) == 2
        h.now += 21 * 3600
        h.answer = True
        h.look()
        assert h.state["state"] == LD.READY and h.here() == OLD and h.said[-1][0] == "A new Discord is ready"


def test_a_yes_holds_when_the_download_fails():
    with home() as h:
        h.server.offer(NEW, fresh(NEW))
        h.server.stop_after = 3000
        h.look()
        h.server.stop_after = None
        h.look()
        assert len(h.questions) == 1 and h.state["state"] == LD.READY


def test_a_yes_holds_while_another_look_is_at_it():
    with home() as h:
        h.server.offer(NEW, fresh(NEW))
        other = LD.lock(h.root)

        def ask(*a):
            other.__enter__()
            threading.Timer(1, other.__exit__, (None, None, None)).start()
            return True
        LD.refresh(h.root, linux, now=h.now, say=lambda *a: None, question=ask)
        assert h.state["state"] == LD.READY


def test_a_clock_that_was_wrong_silences_nothing():
    for answer in (False, None):
        with home() as h:
            h.server.offer(NEW, fresh(NEW))
            h.answer, h.now = answer, NOW + DAY          # (a day ahead, then right again)
            h.look()
            h.now = NOW
            h.look()
            assert len(h.questions) == 2
    with home(mode="off") as h:
        h.now = NOW + 400 * DAY
        h.look()
        h.now = NOW
        h.look()
        assert ["no longer" in s[0] for s in h.said] == [True, False]


def test_without_a_window_to_ask_in_it_names_the_command():
    with home() as h:
        h.server.offer(NEW, fresh(NEW))
        h.answer = None
        h.look()
        assert "--update" in h.said[-1][1] and "Discord stops connecting" in h.said[-1][0] and h.beside() == []


def test_auto_renews_it_without_a_question():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert not h.questions and h.state["state"] == LD.READY and h.here() == OLD
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEW
        conf = linux.install_conf(h.root)
        assert conf["discord_build"] == NEW and conf["phoenix"] == linux.load_conf(h.root)["phoenix"] == h.binary
        assert stat.S_IMODE(os.stat(h.binary).st_mode) == 0o755 and h.scans and h.state["state"] == LD.TRIAL
        with open(os.path.join(h.root, "runtime", LD.END)) as f:
            assert int(f.read()) == NOW - DAY + LD.LIFE
        # the start after it needs no scan, and a day later there is nothing to do
        n, asked = len(h.scans), len(h.server.asked)
        linux.symbol_map(h.binary, os.path.join(h.root, "symbols-cache.json"))
        h.now += DAY
        h.look()
        assert len(h.scans) == n and len(h.server.asked) == asked


def test_without_a_choice_it_renews_by_itself():
    for left in (2.0, -1.0):
        with home(mode=None, left=left) as h:
            assert not os.path.exists(os.path.join(h.root, "launcher.json"))
            h.server.offer(NEW, fresh(NEW))
            h.look()
            assert not h.questions and h.state["state"] == LD.READY and h.here() == OLD
            title, body, window = h.said[-1]
            if left > 0:                                 # what happened, why, when it goes in, and how to be asked instead
                assert len(h.said) == 1 and title == "A new Discord is ready" and not window
                assert NEW in body and f"stops connecting on {LD.day(h.built + LD.LIFE)}" in body
                assert "the next time Discord starts" in body and "To be asked before the next download, run" in body and "--updates notify`" in body
            else:                                        # (it can't be used: that a new one is on its way, then to open it again)
                assert [s[0] for s in h.said] == ["This Discord no longer connects", "A new Discord is ready"] and window
                assert "Cinder downloads a new one now" in h.said[0][1] and "open it again" in body
            h.said.clear()
            assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEW
            (title, body), = h.said
            assert title == "You have a new Discord" and NEW in body and OLD in body
            assert ("stops connecting on" if left > 0 else "stopped connecting on") in body


def test_only_updates_chosen_by_a_person_count():
    """Other keys of the file are no choice, and a file that can't be read is not "nothing chosen": it asks."""
    for text, asks in (('{"update_base": "https://example.com/x"}', False), ("{}", False), ("", True), ('{"updates": "au', True), ("[]", True),
                       ('{"updates": "sometimes"}', True), ('{"updates": null}', True)):
        with home(mode=None) as h:
            h.put("data/launcher.json", text)
            h.server.offer(NEW, fresh(NEW))
            h.answer = False
            h.look()
            assert (len(h.questions), downloads(h)) == ((1, 0) if asks else (0, 1)), text
            assert (h.state.get("state") == LD.READY) != asks, text


def test_a_later_notify_asks_about_the_rest_of_a_download():
    with home(mode=None) as h:
        h.server.offer(NEW, fresh(NEW))
        h.server.stop_after = 4000
        h.look()
        assert not h.questions and len(h.beside()) == 1
        h.server.stop_after, h.answer = None, False
        h.mode("notify")
        h.look()
        assert len(h.questions) == 1 and downloads(h) == 1 and not h.state.get("state")


def test_a_later_off_keeps_a_ready_discord_out():
    with home(mode=None) as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        h.mode("off")
        assert h.start() == 0 and h.here() == OLD
        h.look()
        assert h.beside() == [] and h.state["state"] == "" and h.start() == 0 and h.here() == OLD


def test_a_download_nobody_asked_for_lets_discord_start_first():
    for mode, left, ran, wait in ((None, 2, 0, 60), (None, 2, 45, 15), (None, 2, 900, 0), (None, -1, 0, None), ("notify", 2, 0, None)):
        with home(mode=mode, left=left) as h, mock.patch.object(LD, "LET_START", 60), mock.patch.object(LD, "running_for", return_value=ran):
            h.server.offer(NEW, fresh(NEW))
            slept = []

            def sleep(secs):
                assert downloads(h) == 0
                with LD.lock(h.root):                    # (nobody waits for this wait)
                    slept.append(secs)
            with mock.patch.object(LD.time, "sleep", sleep):
                h.look()
            assert slept == ([] if wait is None else [wait]) and h.state["state"] == LD.READY, (mode, left, ran)


def test_a_choice_made_during_that_wait_counts():
    for choice in ("notify", "off"):
        with home(mode=None) as h, mock.patch.object(LD.time, "sleep", lambda secs: h.mode(choice)):
            h.server.offer(NEW, fresh(NEW))
            h.look()
            assert downloads(h) == 0 and h.beside() == [] and h.here() == OLD, choice


def test_off_only_warns():
    with home(mode="off") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        h.look()
        assert h.server.asked == [] and not h.questions and len(h.said) == 1 and "in 2 days" in h.said[0][0]
        h.now += 3 * DAY
        h.look()
        assert "no longer connects" in h.said[1][0] and h.said[1][2] is True and h.beside() == []   # (a window too)


def test_nothing_is_said_or_asked_while_there_is_time():
    for mode in U.MODES:
        with home(mode=mode, left=3.5) as h:
            h.server.offer(NEW, fresh(NEW))
            h.look()
            assert (h.server.asked, h.questions, h.said, h.here()) == ([], [], [], OLD), mode


# ---------------------------------------------------------------- which build

def listed(entry, built: object = NOW - DAY, **kw):
    return {"status": "ok", "cinder": "0.9.0", "built": built, **entry, **kw}


def test_a_tested_build_is_taken_early_and_before_a_newer_one():
    for left in (6.5, 1, -1):
        with home(mode="auto", left=left) as h:
            h.compat({NEW: listed(h.server.offer(NEW, fresh(NEW), latest=False))})
            h.server.offer(NEWER, fresh(NEWER))
            h.look()
            assert h.state["ready"]["version"] == NEW, left


def test_a_download_nobody_asked_for_waits_for_the_second_week():
    """Releases can come every few days, each with another tested Discord: that is no reason for 340 MB each time."""
    for mode in (None, "auto", "notify"):
        with home(mode=mode, left=10) as h:
            h.compat({NEW: listed(h.server.offer(NEW, fresh(NEW), latest=False))})
            h.look()
            assert (h.state.get("state") == LD.READY) == (mode == "notify") and downloads(h) == len(h.questions), mode
    with home(mode="notify", left=10) as h:              # (a yes from before counts)
        h.compat({NEW: listed(h.server.offer(NEW, fresh(NEW), latest=False))})
        h.server.stop_after = 4000
        h.look()
        h.server.stop_after = None
        h.mode("auto")
        h.look()
        assert h.state["state"] == LD.READY and len(h.questions) == 1
    with home(mode=None, left=10) as h:                  # (nor does one that doesn't work with Cinder wait)
        h.compat({OLD: {"status": "bad"}, NEW: listed(h.server.offer(NEW, fresh(NEW), latest=False))})
        h.look()
        assert h.state["state"] == LD.READY


def test_a_tested_build_that_ends_soon_or_needs_a_newer_cinder_is_not():
    for wrong in ({"built": NOW - 12 * DAY}, {"cinder": "1.1.0"}, {"status": "bad"}, {"built": None}):
        with home(mode="auto") as h:
            h.compat({NEW: listed(h.server.offer(NEW, fresh(NEW), latest=False), **wrong)})
            h.server.offer(NEWER, fresh(NEWER))
            h.look()
            assert h.state["ready"]["version"] == NEWER, wrong


def test_builds_a_release_refuses_stay_away():
    for compat, unlisted in (({NEW: {"status": "bad"}}, "try"), ({}, "pause"), ({NEW: {"status": "ok", "cinder": "1.1.0"}}, "try")):
        with home(mode="auto") as h:
            h.compat(compat, unlisted)
            h.server.offer(NEW, fresh(NEW))
            h.look()
            assert h.beside() == [] and h.here() == OLD and "stops connecting" in h.said[0][0], (compat, unlisted)


def test_never_an_older_or_the_same_build():
    for version in (OLD, "2.0.99"):
        with home(mode="auto") as h:
            h.server.offer(version, fresh(version))
            h.look()
            assert h.beside() == [] and "no newer Discord" in h.state["error"]
            assert "no newer Discord" in h.said[0][1] and "--update" not in h.said[0][1]     # (that would find none either)
            h.now += 3 * DAY
            h.look()
            assert "clock is wrong" in h.said[1][1]


def test_only_the_channel_the_app_is_from():
    with home(mode="auto") as h:
        h.put("opt/cinder-phoenix/.cinder-phoenix", f"{OLD}\nptb\n")
        h.server.offer(NEW, fresh(NEW))
        h.server.offer(NEWER, fresh(NEWER), channel="ptb")
        h.look()
        assert h.state["ready"]["version"] == NEWER
        h.start()
        assert LD.marker(h.folder) == (NEWER, "ptb") and linux.install_conf(h.root)["channel"] == "ptb"
    with home(mode="auto") as h:                    # an answer that names another channel's package, or nonsense
        ptb = h.server.offer(NEW, fresh(NEW), channel="ptb")
        for answer in ({"full": {"host_version": [2, 0, 200], "package_sha256": ptb["sha256"], "url": ptb["url"]}}, {"full": None}, [], {},
                       {"full": {"host_version": ["../..", 1], "package_sha256": ptb["sha256"], "url": ptb["url"]}},
                       {"full": {"host_version": [2, 0, 200], "package_sha256": ptb["sha256"], "url": "https://example.com/distro/phoenix/stable/x"}}):
            h.server.answer = json.dumps(answer).encode()
            h.look()
            assert h.beside() == [] and h.state["error"], answer


def test_only_discords_servers():
    with home() as h:
        for url in ("https://example.com/x", h.server.url + "/other", LD.API.replace("/latest", "/else?x")):
            try:
                LD.open_url(url)
                raise AssertionError(url)
            except ValueError:
                pass
        req = mock.Mock(full_url=h.server.url + "/distro/phoenix/a")
        try:
            LD._DiscordOnly().redirect_request(req, None, 302, "", {}, "https://example.com/distro/phoenix/a")
            raise AssertionError
        except urllib.error.URLError:
            pass


def test_discord_is_not_told_that_cinder_asks():
    with home() as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert len(h.server.agents) == 2 and all(re.fullmatch(r"curl/[\d.]+", a) for a in h.server.agents)


# ---------------------------------------------------------------- somebody else's Discord

def test_a_discord_cinder_did_not_install_is_never_touched():
    def foreign(h):
        pass

    def linked(h):                                   # the folder is a link to one that is the user's own
        os.rename(h.folder, h.folder + "-real")
        os.symlink(h.folder + "-real", h.folder)

    def elsewhere(h):                                # Cinder's download is there, but another one is used
        path = h.put("mine/bin/discord-phoenix", program(OLD, h.built), 0o755)
        linux.save_conf(h.root, {**linux.load_conf(h.root), "phoenix": path})

    for own, change in ((False, foreign), (True, linked), (True, elsewhere)):
        for left in (2, -1):
            with home(mode="auto", own=own, left=left) as h:
                change(h)
                h.server.offer(NEW, fresh(NEW))
                before = h.beside()
                h.look()
                h.start()
                assert h.server.asked == [] and h.beside() == before, change
                (title, body, window), = h.said
                assert "Cinder didn't install it" in body and window == (left < 0)


# ---------------------------------------------------------------- what can go wrong

def test_a_download_that_stops_goes_on_later():
    with home(mode="auto") as h:
        entry = h.server.offer(NEW, fresh(NEW))
        h.server.stop_after = 4000
        h.look()
        assert h.here() == OLD and h.start() == 0 and "stopped at 4000" in h.state["error"] and "It tries again later" in h.said[0][1]
        assert len(h.beside()) == 1
        age = time.time() - os.path.getmtime(LD.state_path(h.root))
        assert LD.CHECK_EVERY - LD.RETRY_EVERY - 60 < age < LD.CHECK_EVERY      # the launcher asks again in half an hour
        h.server.stop_after = None
        h.look()
        assert h.server.asked[-1] == (entry["url"][len(h.server.url):], 4000) and (h.state["state"], h.state["error"]) == (LD.READY, None)
        assert h.beside() == [".cinder-phoenix.cinder-next"]


def test_a_package_that_is_not_what_discord_named():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW), sha="0" * 64)
        h.look()
        assert h.beside() == [] and h.here() == OLD and "SHA-256" in h.state["error"]
        assert time.time() - os.path.getmtime(LD.state_path(h.root)) < 60      # not the whole download again in half an hour


def downloads(h):
    return sum(p != "/latest" for p, _ in h.server.asked)


def test_a_package_at_fault_is_not_loaded_again_for_a_while():
    for data, sha in ((fresh(NEW), "0" * 64), (b"nothing", None), (fresh(NEW, cut=6000), None)):
        for mode in ("auto", "notify"):
            with home(mode=mode, left=-1) as h:              # (it has ended: every start looks)
                h.server.offer(NEW, data, sha=sha)
                for _ in range(3):
                    h.look()
                    h.now += 600
                    assert downloads(h) == 1 and "could not get Discord " + NEW in h.state["error"] and h.beside() == [], (mode, h.state, h.server.asked)
                h.server.offer(NEW, fresh(NEW))
                h.now += LD.CHECK_EVERY
                h.look()
                assert h.state["state"] == LD.READY and downloads(h) == 2 and len(h.questions) == (mode == "notify")


def test_a_whole_download_is_not_repeated_without_a_pause():
    """About 340 MB: whatever keeps a build from going in, looks all day long don't fetch it again and again."""
    def broken(h):
        h.server.offer(NEW, fresh(NEW), sha="0" * 64)

    def no_ranges(h):                                    # (stops every time, and can't go on where it stopped)
        h.server.offer(NEW, fresh(NEW))
        h.server.stop_after, h.server.no_ranges = 4000, True

    def full(h):
        h.server.offer(NEW, fresh(NEW))
        real = os.fsync

        def fsync(fd):
            if ".distro" in os.readlink(f"/proc/self/fd/{fd}"):
                raise OSError(errno.ENOSPC, "No space left on device")
            real(fd)
        return mock.patch.object(os, "fsync", fsync)
    for what in (broken, no_ranges, full):
        for left in (2, -1):
            with home(mode=None, left=left) as h, what(h) or contextlib.nullcontext():
                days = []
                for hour in range(8 * 24):
                    h.now = NOW + hour * 3600
                    before = downloads(h)
                    h.look()
                    days += [hour // 24] * (downloads(h) - before)
                most = (9, 3) if what is no_ranges else (5, 2)   # (it asks for the rest, and hears that there is only the whole)
                assert 3 <= len(days) <= most[0] and days.count(0) <= most[1] and h.here() == OLD, (what.__name__, left, days)
                h.server.stop_after = None
                h.server.offer(NEWER, fresh(NEWER))      # (another build has its own turn)
                if what is not full:
                    h.look()
                    assert h.state["state"] == LD.READY and h.state["ready"]["version"] == NEWER, what.__name__


def test_a_try_that_loads_nothing_costs_no_pause():
    small = shutil._ntuple_diskusage(10**6, 10**6 - 1000, 1000)

    def offline(url, *a):
        raise urllib.error.URLError(OSError(errno.ENETUNREACH, "Network is unreachable"))
    for what, left in (("network", 2), ("room", 2), ("network", -1), ("room", -1)):
        with home(mode=None, left=left) as h:
            h.compat({NEW: listed(h.server.offer(NEW, fresh(NEW)))})     # (known from the release: only the package is asked for)
            for _ in range(20):
                if what == "network":
                    h.look(opener=offline)
                else:
                    with mock.patch.object(shutil, "disk_usage", return_value=small):
                        h.look()
                h.now += LD.RETRY_EVERY
                assert h.beside() == [] and not h.state.get("state") and not h.state.get("whole"), what
                assert not any("downloads a new one now" in body for _, body, *_ in h.said), (what, left)      # (none is on its way)
            h.look()
            assert h.state["state"] == LD.READY, (what, h.state)


def test_without_a_network_the_old_one_stays_and_says_when_it_ends():
    with home(mode=None) as h:
        def none(url, *a):
            raise urllib.error.URLError(OSError(errno.ENETUNREACH, "Network is unreachable"))
        h.look(opener=none)
        (title, body, window), = h.said
        assert title == "Discord stops connecting in 2 days" and "It tries again later" in body and not window
        assert h.beside() == [] and h.start() == 0 and h.here() == OLD and not h.state.get("whole")
        age = time.time() - os.path.getmtime(LD.state_path(h.root))
        assert LD.CHECK_EVERY - LD.RETRY_EVERY - 60 < age < LD.CHECK_EVERY           # (again in half an hour)
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert h.state["state"] == LD.READY and not h.questions


def test_a_half_download_that_was_damaged_starts_again_once():
    for sha, wanted in ((None, 2), ("0" * 64, 2)):            # (the half goes on, then the whole one: good, or wrong as well)
        with home(mode="auto") as h:
            h.server.offer(NEW, fresh(NEW), sha=sha)
            h.server.stop_after = 4000
            h.look()
            half, = (os.path.join(os.path.dirname(h.folder), n) for n in h.beside())
            with open(half, "r+b") as f:
                f.write(b"\0" * 500)
            h.server.stop_after = None
            h.server.asked.clear()
            h.look()
            assert [start for p, start in h.server.asked if p != "/latest"] == [4000, 0] and downloads(h) == wanted
            assert (h.state.get("state") == LD.READY) == (sha is None) and bool(h.state.get("skip")) == (sha is not None)


def test_a_clock_too_far_ahead_downloads_once():
    for mode in ("auto", "notify"):
        with home(mode=mode) as h:
            h.server.offer(NEW, fresh(NEW))
            h.now += 40 * DAY
            for _ in range(6):
                h.look()
                assert h.start() == 0
                h.now += LD.CHECK_EVERY
            assert downloads(h) == 1 and h.scans == [] and h.beside() == [] and "clock is wrong" in h.state["error"]
            assert all("clock is wrong" in body and "--update" not in body for _, body, _ in h.said[-2:])
            h.now = NOW                                      # set right: it is a good one after all
            h.look()
            assert h.state["state"] == LD.READY and h.start() == linux.EXIT_RELAUNCH and h.here() == NEW


def test_a_failure_that_is_not_the_packages_keeps_it():
    killed = ["sh", "-c", "head -c 3000; kill -9 $$"]
    for what in ("decoder", "scanner", "marker"):
        with home(mode="auto", left=-1) as h:
            h.server.offer(NEW, fresh(NEW))
            real = os.rename

            def rename(a, b):
                if b == LD.beside(h.folder):
                    raise PermissionError(errno.EACCES, "no")
                real(a, b)
            if what == "scanner":
                h.maps[NEW] = SystemExit("cinder: the scan failed (killed)")
            with mock.patch.object(LD, "decoder", lambda folder: killed if what == "decoder" else ["cat"]), \
                    mock.patch.object(os, "rename", rename if what == "marker" else real):
                for _ in range(3):
                    h.look()
                    assert [n for n in h.beside() if n.endswith(".distro")] == h.beside() != [], what
            assert downloads(h) == 1 and not h.state.get("skip") and not h.state.get("refused") and h.state["error"], what
            h.maps.clear()
            h.look()
            assert h.state["state"] == LD.READY and downloads(h) == 1 and h.beside() == [".cinder-phoenix.cinder-next"], what


def test_nothing_is_downloaded_that_can_not_be_unpacked():
    def none(folder):
        raise OSError("install the program brotli")
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        with mock.patch.object(LD, "decoder", none):
            h.look()
        assert downloads(h) == 0 and h.beside() == [] and "brotli" in h.said[0][1]


def test_an_uninstall_during_the_download_leaves_nothing():
    for when, keeps in ((w, k) for w in ("wait", "download", "scan", "end") for k in (False, True)):   # (keeps: the Discord stays)
        with home(mode="auto") as h:
            h.server.offer(NEW, fresh(NEW))

            def uninstall(*_):
                if not keeps:
                    shutil.rmtree(h.folder)
                shutil.rmtree(h.root)

            def opener(url, *a):
                if when == "download" and "/distro/" in url:
                    uninstall()
                return LD.open_url(url, *a)

            def scan(*a):
                if when == "scan":
                    uninstall()
                return h.scan(*a)

            def spares(folder):
                if when == "end":
                    uninstall()
            with mock.patch.object(linux, "run_scanner", scan), mock.patch.object(LD, "drop_all_but_ready", spares), \
                    mock.patch.object(LD.time, "sleep", uninstall if when == "wait" else lambda s: None):
                h.look(opener=opener)
            assert os.path.lexists(h.folder) == keeps and h.beside() == [], (when, keeps, h.beside())
            assert not os.path.exists(LD.state_path(h.root)) and h.said == [], (when, keeps, h.said)


def test_what_happens_during_the_download_stops_it():
    """`cinder --updates off` and an uninstall: about 340 MB that nobody wants any more aren't loaded to the end."""
    class Slow:
        """The answer in pieces of 1000 bytes, with something that happens after the second one."""
        def __init__(self, r, happens):
            self.r, self.headers, self.status, self.close, self.reads, self.happens = r, r.headers, r.status, r.close, 0, happens

        def read(self, n):
            self.reads += 1
            if self.reads == 3:
                self.happens()
            return self.r.read(1000)

    def off(h):
        LD.LU.set_mode(h.root, "off")

    def gone(h):
        shutil.rmtree(h.folder)
        shutil.rmtree(h.root)

    def kept(h):   # an uninstall that leaves the Discord and the settings
        for name in ("linux.json", "install.conf"):
            os.remove(os.path.join(h.root, name))
    for happens, stops in ((off, True), (gone, True), (kept, True), (lambda h: LD.LU.set_mode(h.root, "notify"), False)):
        with home(mode="auto") as h:
            data = fresh(NEW)
            h.server.offer(NEW, data)
            answers = []

            def opener(url, *a):
                r = LD.open_url(url, *a)
                if "/distro/" not in url:
                    return r
                answers.append(Slow(r, lambda: happens(h)))
                return answers[-1]
            assert len(data) > 5000
            h.look(opener=opener)
            assert len(answers) == 1 and (answers[0].reads == 3) == stops, answers[0].reads
            assert (h.beside() == []) == stops and not h.said[1:], h.said
            assert happens is gone or (h.state.get("state") == LD.READY) == (not stops)
            assert happens is not gone or not os.path.exists(LD.state_path(h.root))
            if happens is off:              # turned on again: it begins again
                LD.LU.set_mode(h.root, "auto")
                h.look()
                assert h.state.get("state") == LD.READY


def test_a_full_disk():
    small = shutil._ntuple_diskusage(10**6, 10**6 - 1000, 1000)
    with home(mode="auto", left=6) as h:
        h.compat({NEW: listed(h.server.offer(NEW, fresh(NEW)))})
        with mock.patch.object(shutil, "disk_usage", return_value=small):
            h.look()
        assert h.beside() == [] and h.here() == OLD and "free space" in h.said[0][1]
    for what in ("package", "unpack"):
        with home(mode="auto") as h:
            h.server.offer(NEW, fresh(NEW))
            full = OSError(errno.ENOSPC, "No space left on device")
            real, seen = os.fsync, []

            def fsync(fd):
                name = os.readlink(f"/proc/self/fd/{fd}")
                if ".cinder-next" in name and (".distro" in name) == (what == "package"):
                    seen.append(name)
                    raise full
                real(fd)
            with mock.patch.object(os, "fsync", fsync):
                h.look()
            assert seen and h.beside() == [] and h.here() == OLD and h.start() == 0 and "No space" in h.state["error"], what
            h.look()
            assert h.state["state"] == LD.READY


def test_a_broken_or_wicked_package():
    out = tarfile.TarInfo("files/../../evil")
    link = tarfile.TarInfo("files/link")
    link.type, link.linkname = tarfile.SYMTYPE, "../../data"
    hard = tarfile.TarInfo("files/hard")
    hard.type, hard.linkname = tarfile.LNKTYPE, "/etc/hostname"
    for data in (fresh(NEW, cut=6000), fresh(NEW, extra=[out]), fresh(NEW, extra=[link]), fresh(NEW, extra=[hard]), b"nothing", package(b"no program")):
        with home(mode="auto") as h:
            h.server.offer(NEW, data)
            h.look()
            assert h.beside() == [] and h.here() == OLD and h.state["error"] and h.start() == 0
            assert not os.path.exists(os.path.join(h.t, "evil"))


def test_links_of_a_package_are_followed_before_something_is_written():
    def link(name, to):
        info = tarfile.TarInfo("files/" + name)
        info.type, info.linkname = tarfile.SYMTYPE, to
        return info

    def unpacked(t, *extra):
        with open(os.path.join(t, "p"), "wb") as f:
            f.write(package(b"program", extra=extra))
        LD.unpack(os.path.join(t, "p"), ["cat"], os.path.join(t, "a", "new"))
        return os.path.join(t, "a", "new")
    up, out = link("d/e/up", ".."), link("out", "d/e/up/../..")
    for extra in ([up, out, tarfile.TarInfo("files/out/evil")], [up, out, tarfile.TarInfo("files/out/evil/x")], [up, out], [out, up]):
        with tempfile.TemporaryDirectory() as t:
            try:
                unpacked(t, *extra)
            except LD.BadPackage as e:
                assert "out of its folder" in str(e) or "outside its folder" in str(e), e
            else:
                raise AssertionError([m.name for m in extra])
            assert os.listdir(os.path.join(t, "a")) == ["new"]
    with tempfile.TemporaryDirectory() as t:   # links that stay inside are kept, also below a folder that is a link itself
        os.mkdir(os.path.join(t, "real"))
        os.symlink("real", os.path.join(t, "a"))
        new = unpacked(t, link("lib/x.so", "x.so.1"), tarfile.TarInfo("files/lib/x.so.1"), link("lib64", "lib"), tarfile.TarInfo("files/lib64/y"))
        assert os.readlink(os.path.join(new, "lib/x.so")) == "x.so.1" and sorted(os.listdir(os.path.join(new, "lib"))) == ["x.so", "x.so.1", "y"]


def test_a_decoder_that_fails():
    with home(mode="auto") as h, mock.patch.object(LD, "decoder", lambda folder: ["sh", "-c", "cat; exit 3"]):
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert h.beside() == [] and h.here() == OLD and "decoder" in h.state["error"]


def test_a_build_the_scan_does_not_like_is_refused_until_cinder_changes():
    part = {**GOOD, "symbols": dict(list(GOOD["symbols"].items())[1:])}
    for result in (linux.ScanFailed("cinder-scan hung"), (part, [], []), (GOOD, [["x", linux.INTERNAL_ERROR + ": y"]], [])):
        with home(mode="auto") as h:
            h.server.offer(NEW, fresh(NEW))
            h.maps[NEW] = result
            h.look()
            assert h.beside() == [] and h.here() == OLD and "doesn't work with this Cinder" in h.state["error"]
            n = len(h.server.asked)
            h.look()
            assert [p for p, _ in h.server.asked[n:]] == ["/latest"]        # not downloaded again
            h.maps.clear()
            with mock.patch.object(linux, "patcher_hash", return_value="another"):
                h.look()
            assert h.state["state"] == LD.READY


def lacking(*starts):
    """The scan of a Discord in which Cinder doesn't find the required functions whose names begin so."""
    return {**GOOD, "symbols": {n: v for n, v in GOOD["symbols"].items() if not n.startswith(starts)}}, [], []


def test_a_build_that_only_lacks_functions_is_taken_once_the_old_one_has_ended():
    """Refused before the end, and that refusal is still in discord.json when it comes. `cinder --update` does the same."""
    off = "Off in it until a Cinder update: plugins that use messages and other events, Cinder's pages in Discord's settings."
    for mode in ("auto", "notify"):
        with home(mode=mode, left=1) as h:
            h.server.offer(NEW, fresh(NEW))
            h.maps[NEW] = lacking("gateway_utf8_", "settings_page_")
            h.look()
            h.now = NOW + DAY - 1                         # the last second
            h.look()
            assert downloads(h) == 1 and h.beside() == [] and "doesn't find gateway_utf8_got" in h.state["error"], (mode, h.state)
            assert NEW in h.state["refused"] and "--update" not in h.said[-1][1] and not any(off in x[1] for x in h.said)
            h.now += 1
            h.questions.clear()
            h.look()
            assert downloads(h) == 2 and h.state["state"] == LD.READY and not h.state["refused"] and h.state["error"] is None, (mode, h.state)
            assert [off in q[1] and "wasn't tested" not in q[1] for q in h.questions] == [True] * (mode == "notify")
            assert h.said[-1] == ("A new Discord is ready", f"Quit Discord and open it again to get Discord {NEW}. {off}", True)
            with mock.patch.object(LD.time, "time", lambda: h.now):
                assert off[:-1] in said_by(linux.status, h.root)
            assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEW and h.said[-1][1].endswith(off)


def test_with_updates_off_it_only_says_how_to_get_it():
    with home(mode="auto", left=1) as h:
        h.server.offer(NEW, fresh(NEW))
        h.maps[NEW] = lacking("settings_page_")
        h.look()
        assert NEW in h.state["refused"]
        h.mode("off")
        n, h.now = len(h.server.asked), NOW + DAY
        h.look()
        assert len(h.server.asked) == n and h.beside() == [] and h.start() == 0 and h.here() == OLD and not h.questions
        title, body, window = h.said[-1]
        assert title == "This Discord no longer connects" and window and body.endswith("--update in a terminal.")


def test_what_else_is_against_a_build_counts_after_the_end_too():
    def crashed(h):
        h.look()
        h.start()
        with mock.patch.object(LD.time, "time", lambda: NOW):
            for _ in range(2):
                linux.exited(h.root, "k", 139, 2)

    def broken(h):
        h.server.offer(NEW, fresh(NEW), sha="0" * 64)
        h.look()

    def listed_bad(h):
        h.compat({NEW: {"status": "bad"}})
        h.look()

    def scan(result):
        def refuse(h):
            h.maps[NEW] = result
            h.look()
        return refuse
    both = lacking("settings_page_")
    for what in (crashed, broken, listed_bad, scan(linux.ScanFailed("cinder-scan hung")), scan((both[0], [["x", linux.INTERNAL_ERROR + ": y"]], []))):
        with home(mode="auto", left=1) as h:
            h.server.offer(NEW, fresh(NEW))
            what(h)
            assert h.here() == OLD and h.beside() == [] and (NEW in h.state.get("refused", {}) or what in (broken, listed_bad)), h.state
            h.now = NOW + DAY + 60
            h.look()
            assert h.here() == OLD and h.beside() == [] and not h.state.get("state"), h.state
    with home(mode="auto", left=1) as h, mock.patch.object(linux, "runtime_load_problem", lambda so: None if h.folder + os.sep in so else "libnew.so.1"):
        h.server.offer(NEW, fresh(NEW))
        h.maps[NEW] = both                                # (lacks functions, and can't start here at all)
        for h.now in (NOW, NOW + DAY + 60):
            h.look()
            assert h.beside() == [] and "libnew.so.1" in h.state["refused"][NEW]["why"] and downloads(h) == 1, h.state


def test_a_new_cinder_that_lacks_functions_in_the_waiting_discord():
    for ended in (False, True):
        with home(mode="auto", left=1) as h:
            h.server.offer(NEW, fresh(NEW))
            h.look()
            h.maps[NEW] = lacking("icon_names")
            os.remove(os.path.join(h.root, "symbols-cache.json"))
            h.now = NOW + DAY - (not ended)
            with mock.patch.object(linux, "patcher_hash", return_value="another"):
                assert h.start() == (linux.EXIT_RELAUNCH if ended else 0)
            assert h.here() == (NEW if ended else OLD) and ("icons that plugins put into menus" in h.said[-1][1]) == ended, h.said
            assert (NEW in h.state.get("refused", {})) != ended
    with home(mode="auto", left=-1) as h:                 # the other way round: another Cinder finds them all
        h.server.offer(NEW, fresh(NEW))
        h.maps[NEW] = lacking("icon_names")
        h.look()
        h.maps.clear()
        os.remove(os.path.join(h.root, "symbols-cache.json"))
        with mock.patch.object(linux, "patcher_hash", return_value="another"):
            assert h.start() == linux.EXIT_RELAUNCH and "Off in it" not in h.said[-1][1], h.said


def test_what_is_off_is_known_for_every_required_function():
    helpers = {"gateway_peek", "gateway_parse_a", "gateway_decode", "gateway_poll"}    # (the runtime doesn't use them on Linux)
    for name in cinder_symbols.required("l"):
        text = LD.less([name])
        assert ("perhaps" in text) == (name in helpers) and text.endswith("."), (name, text)
    assert LD.less(["gateway_peek", "crash_reports_gate_branch"]) == "Cinder stays off in it until a Cinder update."


def test_a_scan_that_could_not_run_says_nothing_about_the_build():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.maps[NEW] = SystemExit("cinder: the scan failed (killed)")
        h.look()
        assert not h.state.get("state") and not h.state.get("refused") and h.here() == OLD


def test_a_new_cinder_scans_the_waiting_discord_again():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        h.maps[NEW] = linux.ScanFailed("no")
        with mock.patch.object(linux, "patcher_hash", return_value="another"):
            assert h.start() == 0
        assert h.here() == OLD and h.beside() == [] and h.state["state"] == ""


def program_of(name):
    return shutil.which(name) or "/bin/" + name


def runs(folder):
    """A program from this folder that runs until it is killed. (A copy of sh: sleep may be one that goes by its name.)"""
    path = os.path.join(folder, "bin", "helper")
    shutil.copy(program_of("sh"), path)
    return subprocess.Popen([path, "-c", "read x"], stdin=subprocess.PIPE)


def test_a_running_discord_is_never_touched():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        p = runs(h.folder)
        try:
            h.look()
            assert h.state["state"] == LD.READY and h.start() == 0 and h.here() == OLD
        finally:
            p.kill()
            p.communicate()
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEW


class Killed(BaseException):
    pass


def test_a_swap_that_is_cut_short_anywhere():
    for at in range(8):
        for when in ("before", "after"):
            with home(mode="auto") as h:
                h.server.offer(NEW, fresh(NEW))
                h.look()
                real, count = os.rename, [0]

                def rename(a, b, *k):
                    count[0] += 1
                    if count[0] == at + 1 and when == "before":
                        raise Killed
                    real(a, b, *k)
                    if count[0] == at + 1:
                        raise Killed
                with mock.patch.object(os, "rename", rename), mock.patch.object(LD.U, "write_json", _json_with(rename)):
                    with contextlib.suppress(Killed):
                        h.start()
                h.start()
                assert h.here() == NEW and h.state["state"] == LD.TRIAL and h.beside() == [".cinder-phoenix.cinder-old"], (at, when)
                assert linux.install_conf(h.root)["discord_build"] == NEW


def _json_with(rename):
    """write_json as it is, but a cut at its rename is a cut there too."""
    def write(path, obj):
        with open(path + ".x", "w") as f:
            json.dump(obj, f)
        rename(path + ".x", path)
    return write


def test_the_new_app_can_not_be_moved_in():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        real = os.rename

        def rename(a, b, *k):
            if a.endswith(".cinder-next"):
                raise OSError(errno.EXDEV, "no")
            real(a, b, *k)
        with mock.patch.object(os, "rename", rename):
            assert h.start() == 0
        assert h.here() == OLD and h.start() == linux.EXIT_RELAUNCH and h.here() == NEW


def test_an_app_that_can_not_be_moved_keeps_its_warnings():
    with home(mode="auto") as h:                    # (its folder is a mount point, say)
        h.server.offer(NEW, fresh(NEW))
        h.look()
        with mock.patch.object(os, "rename", side_effect=OSError(errno.EBUSY, "busy")):
            assert h.start() == 0
        assert h.here() == OLD and h.state["state"] == LD.READY
        h.now += 3 * DAY
        said = len(h.said)
        h.look()                                                    # (at a start: the swap comes right after it)
        assert len(h.said) == said
        with mock.patch.object(LD, "in_use", lambda *a: True):      # the old one was opened
            h.look()
        assert h.said[-1][0] == "A new Discord is ready" and h.said[-1][2] is True


def test_a_download_for_a_discord_that_is_no_longer_used_goes():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert h.beside() == [".cinder-phoenix.cinder-next"]
        path = h.put("mine/bin/discord-phoenix", program(OLD, h.built), 0o755)
        linux.save_conf(h.root, {**linux.load_conf(h.root), "phoenix": path})
        h.look()
        assert h.beside() == [] and h.here() == OLD and h.state["state"] == ""


def test_an_update_by_hand_in_between():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        h.put("opt/cinder-phoenix/.cinder-phoenix", f"{NEWER}\nstable\n")
        h.put("opt/cinder-phoenix/bin/discord-phoenix", program(NEWER, NOW), 0o755)
        assert h.start() == 0 and h.here() == NEWER and h.beside() == []


def test_two_looks_at_once():
    with home(mode="auto") as h, LD.lock(h.root):
        h.server.offer(NEW, fresh(NEW))
        assert h.look() == 0 and h.server.asked == []


def test_what_it_needs_and_what_is_free_are_never_the_same_number():
    size = 425_000_000                                              # (four times that: 1.7 GB)
    for free, said in ((1_660_000_000, "it needs 1.7 GB, and 40 MB of that is missing"), (1_699_999_000, "and 1 MB of that is missing"),
                       (900_000_000, "it needs 1.7 GB, 0.9 GB is free")):
        with tempfile.TemporaryDirectory() as t, mock.patch.object(shutil, "disk_usage", return_value=shutil._ntuple_diskusage(2 * free, free, free)):
            try:
                LD.need_room(os.path.join(t, "x"), size)
            except LD.NoRoom as e:
                assert str(e).endswith(said), e
            else:
                raise AssertionError(free)


# ---------------------------------------------------------------- the new one on trial

def swapped(h):
    h.server.offer(NEW, fresh(NEW))
    h.look()
    assert h.start() == linux.EXIT_RELAUNCH


def test_a_new_discord_that_crashes_gives_way_to_the_old_one():
    with home(mode="auto") as h, mock.patch.object(LD, "tell", lambda *a: h.said.append(a)), \
            mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        assert linux.exited(h.root, "k", 139, 2) == 0 and h.here() == NEW
        assert linux.exited(h.root, "k", 143, 2) == 0 and linux.exited(h.root, "k", 0, 2) == 0      # (ended from outside; a link handed over)
        assert linux.exited(h.root, "k", 139, 2) == linux.EXIT_RELAUNCH
        assert h.here() == OLD and h.beside() == [] and h.said[-1][0] == "The old Discord is back"
        assert linux.install_conf(h.root)["discord_build"] == OLD
        n = len(h.server.asked)
        h.look()
        assert [p for p, _ in h.server.asked[n:]] == ["/latest"] and h.beside() == []       # not that one again


def test_the_first_crash_of_a_new_discord_says_what_comes_next():
    for left, after in ((2, "Cinder puts the old one back."), (-1, "Cinder tries it with your plugins and themes off.")):
        with home(mode="auto", left=left) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            swapped(h)
            said = []
            for rc in (0, 143, 139):                                # a link handed over, ended from outside: no crash
                assert linux.exited(h.root, "k", rc, 2, lambda *a: said.append(a)) == 0 and bool(said) == (rc == 139), (rc, said)
            assert said == [("The new Discord closed right after its start", "Open Discord again. If that happens once more, " + after)]
            linux.exited(h.root, "k", 139, 2, lambda *a: said.append(a))
            assert "The new Discord closed right after its start" not in [title for title, _ in said[1:]], said
    for left, after in ((2, "Cinder puts the old one back."), (-1, "--update in a terminal to look for another one.")):
        with home(mode="auto", left=left) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            swapped(h)                                              # it ends with an error, as without a library that it needs
            said = []
            assert linux.exited(h.root, "k", 127, 2, lambda *a: said.append(a)) == 0
            assert len(said) == 1 and said[0][0] == "The new Discord closed right after its start" and said[0][1].endswith(after), said
            for rc in (0, 142, 143):                                # said once
                linux.exited(h.root, "k", rc, 2, lambda *a: said.append(a))
            assert len(said) == 1, said
    # with a new Cinder too there is one notification, not two
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        said = []
        linux.save_state(h.root, {"trial": {"key": "k", "version": "1.1.0", "build": "1.1.0+a", "from": "1.0.0+a"}})
        linux.exited(h.root, "k", 139, 2, lambda *a: said.append(a))
        assert [title for title, _ in said] == ["Discord closed right after Cinder's update"], said


def test_a_quit_that_hung_is_no_crash_of_the_new_one():
    """Discord got stuck while it was quitting and was ended for it (runtime/platform/linux/exit.cpp), soon after its start."""
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        for _ in range(3):
            assert linux.exited(h.root, "k", 142, 2) == 0 and h.here() == NEW and h.state["trial"]["crashes"] == 0, h.state
        assert h.state["state"] == LD.TRIAL and h.beside() == [".cinder-phoenix.cinder-old"]   # (nor does it say that it works)
        assert linux.exited(h.root, "k", 139, 2) == 0 and linux.exited(h.root, "k", 142, 2) == 0
        assert linux.exited(h.root, "k", 1, 2) == linux.EXIT_RELAUNCH and h.here() == OLD      # (any other error counts)


def test_a_persons_files_in_the_new_app_are_kept_also_when_they_can_not_be_moved_at_once():
    """The new one crashed, the old one is back, and the folder with the person's files can't get its new name yet."""
    rename = os.rename

    def stuck(src, dst, **kw):
        if ".kept" in os.path.basename(dst):
            raise OSError(errno.EBUSY, "made up")
        return rename(src, dst, **kw)

    def notes():
        return sorted(os.path.join(d, n) for d, _, files in os.walk(os.path.dirname(h.folder)) for n in files if n.startswith("notes"))

    for later in ("a look", "a download", "another crash"):
        with home(mode="auto") as h, mock.patch.object(LD, "tell", lambda *a: h.said.append(a)), mock.patch.object(LD.time, "time", lambda: h.now):
            swapped(h)
            h.put("opt/cinder-phoenix/mine/notes", "mine")
            with mock.patch.object(LD.os, "rename", stuck):
                assert [linux.exited(h.root, "k", 139, 2) for _ in range(2)] == [0, linux.EXIT_RELAUNCH] and h.here() == OLD, later
                assert len(notes()) == 1 and h.said[-1][0] == "The old Discord is back" and "kept" not in str(h.said), (later, h.said)
                if later != "a look":
                    h.server.offer(NEWER, fresh(NEWER))
                    h.now += LD.CHECK_EVERY
                    h.look()                                        # (it deletes what other downloads left, before and after)
                    assert len(notes()) == 1 and h.state["state"] == LD.READY, (later, h.beside(), h.state)
                if later == "another crash":
                    assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEWER
                    h.put("opt/cinder-phoenix/mine/notes2", "mine too")
                    assert [linux.exited(h.root, "l", 139, 2) for _ in range(2)] == [0, linux.EXIT_RELAUNCH] and h.here() == OLD
                    assert len(notes()) == 2, h.beside()
            h.now += LD.CHECK_EVERY
            h.look()
            many = 2 if later == "another crash" else 1
            kept = [h.folder + ".kept", h.folder + ".kept-2"][:many]
            assert notes() == sorted(os.path.join(k, "mine", "notes" + ("2" if i else "")) for i, k in enumerate(kept)), (later, h.beside())
            assert [n for n in h.beside() if "failed" in n] == [] and all(k in str(h.said) for k in kept), (later, h.said)


def test_what_an_older_cinder_left_of_one_that_crashed_is_not_deleted_whole():
    """Its way back was cut off before the person's files were out. Every clean-up of downloads comes by that folder."""
    for what in ("known", "no list", "no marker", "stuck", "empty"):
        with home(mode="auto") as h:
            bad = LD.was_failed(h.folder)
            assert os.path.basename(bad) == ".cinder-phoenix.cinder-next.bad"
            shutil.copytree(h.folder, bad)
            time.sleep(0.05)   # (file times move in steps of some milliseconds: later than the install)
            if what in ("known", "stuck"):
                with open(os.path.join(bad, LD.FILES), "wb") as f:
                    f.writelines(sorted(LD.contents(bad)))
            if what == "no marker":
                os.remove(os.path.join(bad, LD.MARKER))
            if what == "empty":
                shutil.rmtree(bad)
                os.mkdir(bad)
            else:
                h.put("opt/.cinder-phoenix.cinder-next.bad/mine/notes", "mine")
            for folder in (h.folder, h.folder.replace("/opt/", "//opt//")):
                LD.drop(folder)
                LD.drop_all_but_ready(folder)
                assert os.path.isdir(bad), what
            h.server.offer(NEW, fresh(NEW))
            clear = LD.clear
            with mock.patch.object(LD, "clear", lambda root, folder, path: clear(root, folder, path) if (what, path) != ("stuck", bad) else os.rmdir(path)):
                for _ in range(2):
                    h.look()
                    h.now += LD.CHECK_EVERY
                assert h.state["state"] == LD.READY and h.start() == linux.EXIT_RELAUNCH and h.here() == NEW, (what, h.state)
                settled(h)
            stays = what in ("no marker", "stuck")
            at = os.path.join(bad if stays else h.folder + ".kept", "mine", "notes")
            assert os.path.isfile(at) == (what != "empty") and os.path.lexists(bad) == stays, (what, h.beside())
            assert str(h.said).count(bad if stays else h.folder + ".kept") == (what != "empty"), (what, h.said)


def test_files_that_can_never_be_moved_are_named_once():
    with home(mode="auto") as h, mock.patch.object(LD, "tell", lambda *a: h.said.append(a)), mock.patch.object(LD.time, "time", lambda: h.now):
        swapped(h)
        h.put("opt/cinder-phoenix/mine/notes", "mine")
        h.put("opt/.cinder-phoenix.cinder-failed.cinder-old/.cinder-phoenix", "of another app\n")
        stays, clear = os.path.join(os.path.dirname(h.folder), ".cinder-phoenix.cinder-failed"), LD.clear
        with mock.patch.object(LD, "clear", mock.Mock(side_effect=OSError("made up"))):
            assert [linux.exited(h.root, "k", 139, 2) for _ in range(2)] == [0, linux.EXIT_RELAUNCH] and stays not in str(h.said)
            for _ in range(3):
                h.now += LD.CHECK_EVERY
                h.look()
                assert str(h.said).count(stays) == 1 and h.state["stuck"] == [stays], h.said
        with mock.patch.object(LD, "in_use", lambda *f: stays in f):
            h.look()
            assert os.path.isdir(stays)
        h.look()
        assert LD.clear is clear and not os.path.exists(stays) and "stuck" not in h.state, h.beside()
        assert h.beside() == [".cinder-phoenix.cinder-failed.cinder-old", "cinder-phoenix.kept"]


def test_after_the_way_back_nobody_is_sent_to_the_one_that_crashed():
    """`cinder --update` would find only that one, so neither --status nor the warning names it."""
    waits = "looks for another one and tells you"
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        for _ in range(2):
            linux.exited(h.root, "k", 139, 2)
        for look in (False, True):
            if look:
                h.look()
                title, body = h.said[-1][:2]
                assert title == "Discord stops connecting in 2 days" and LD.CRASHED in body and waits in body and "--update" not in body, h.said
            for text in (said_by(linux.status, h.root), said_by(linux.doctor, h.root)):
                assert LD.CRASHED in text and waits in text and "--update" not in text, (look, text)
        for restart in range(4):                                    # that one is still all there is
            n, h.now = len(h.server.asked), h.now + LD.CHECK_EVERY
            h.look()
            assert [p for p, _ in h.server.asked[n:]] == ["/latest"] and h.start() == 0 and h.here() == OLD and h.beside() == [], (restart, h.state)
            assert linux.exited(h.root, "k", 0, linux.CRASH_SECS) == 0
        h.mode("off")                                               # (then Cinder doesn't look: only that command does)
        assert "--update" in said_by(linux.status, h.root)
        h.mode("auto")
        h.server.offer(NEWER, fresh(NEWER))
        h.look()
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEWER


def test_the_advice_to_update_stays_where_it_helps():
    """No answer from Discord: the user can try. A library that is missing: once the old one has ended, the installer can get it."""
    for left in (2, -1):
        with home(mode="auto", left=left) as h, mock.patch.object(LD.time, "time", lambda: NOW), \
                mock.patch.object(linux, "runtime_load_problem", lambda so: "libx" if so != h.binary else None):
            h.look(opener=mock.Mock(side_effect=OSError("no network")))
            assert "--update" in h.said[-1][1] and "get a new one: quit" in said_by(linux.status, h.root)
            h.server.offer(NEW, fresh(NEW))
            h.now += DAY - 1 if left > 0 else 700
            h.look()
            assert "libx" in h.said[-1][1] and ("--update" in h.said[-1][1]) == (left < 0), h.said
            assert ("get a new one: quit" in said_by(linux.status, h.root)) == (left < 0)


def test_once_the_old_one_has_ended_the_one_that_crashed_is_better_than_none():
    """It may crash only with Cinder: then the third start opens it without Cinder, and the old one can't connect any more."""
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        for _ in range(2):
            linux.exited(h.root, "k", 139, 2)
        assert LD.left_out(h.root, linux, h.binary, OLD, NOW) == {NEW: LD.CRASHED}
        h.now += 3 * DAY
        h.look()
        assert h.here() == OLD and "--update" in h.said[-1][1] and LD.CRASHED in h.said[-1][1], h.said
        with mock.patch.object(LD.time, "time", lambda: h.now):
            assert "get a new one: quit" in said_by(linux.status, h.root)
        assert LD.left_out(h.root, linux, h.binary, OLD, h.now) == {}
        # as install.sh puts it in: it is no trial, and what is left are the starts without plugins and without Cinder
        h.put("opt/cinder-phoenix/.cinder-phoenix", f"{NEW}\nstable\n")
        h.put("opt/cinder-phoenix/bin/discord-phoenix", program(NEW, NOW - DAY), 0o755)
        assert [linux.exited(h.root, "n", 139, 2, safe=s) for s in (False, False, True)] == [0, linux.EXIT_SAFE, linux.EXIT_STOCK]
        h.server.offer(NEWER, fresh(NEWER))
        h.look()
        assert h.state["crashed"] == NEW and h.start() == linux.EXIT_RELAUNCH and h.here() == NEWER


def test_when_the_one_there_crashes_one_that_only_lacks_something_is_better():
    with crashing() as h:
        h.server.offer(NEWER, fresh(NEWER))
        h.maps[NEWER] = lacking("settings_page_")
        h.look()
        assert "settings_page_" in h.state["error"] and LD.left_out(h.root, linux, h.binary, NEW, NOW) == {NEW: LD.CRASHED}
        assert "get a new one: quit" in said_by(linux.status, h.root)
        st = h.state
        LD.refuse(st, NEWER, linux.patcher_hash(), LD.CRASHED)
        LD.save(h.root, st)
        h.look()
        assert set(LD.left_out(h.root, linux, h.binary, NEW, NOW)) == {NEW, NEWER} and "--update" not in said_by(linux.status, h.root)


def test_another_cinder_tries_the_one_that_crashed_again():
    """Also one with the same patcher files: what crashed can be the runtime. The background tries it, with the way back."""
    for cinder in ("1.0.0+abc", "1.0.1+def"):
        with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
            swapped(h)
            for _ in range(2):
                linux.exited(h.root, "k", 139, 2)
            h.put("data/app/VERSION", cinder + "\n")
            again = cinder != "1.0.0+abc"
            assert LD.left_out(h.root, linux, h.binary, OLD, NOW) == {NEW: LD.CRASHED + (LD.BEFORE if again else "")}
            h.look()
            assert (h.start() == linux.EXIT_RELAUNCH) == again and h.here() == (NEW if again else OLD)
            if again:                                               # it still crashes: the old one is back once more
                assert [linux.exited(h.root, "another", 139, 2) for _ in range(2)] == [0, linux.EXIT_RELAUNCH] and h.here() == OLD
                assert LD.left_out(h.root, linux, h.binary, OLD, NOW) == {NEW: LD.CRASHED}


def test_a_refused_one_that_runs_after_all_is_not_refused_any_more():
    """Put in by hand, and it lasted before any look: nothing says that it crashes. How another copy ran says nothing about it."""
    for other in (False, True):
        with home(mode="auto", left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            st = h.state
            LD.refuse(st, OLD, linux.patcher_hash(), LD.CRASHED)
            LD.save(h.root, st)
            if other:
                linux.save_conf(h.root, dict(linux.load_conf(h.root), phoenix=h.put("phx/bin/discord-phoenix", program(NEWER, NOW), 0o755)))
            linux.exited(h.root, "k", 0, linux.CRASH_SECS)
            assert (OLD in h.state["refused"]) == other
            h.look()
            if other:
                assert h.state["crashed"] == OLD
            else:
                assert "crashed" not in h.state and "closes right after" not in said_by(linux.status, h.root)


def test_a_refused_one_that_was_put_in_by_hand():
    """The next good one takes its place. When it runs after all, it stays."""
    for works in (False, True):
        with home(mode="auto", left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            st = h.state
            LD.refuse(st, OLD, linux.patcher_hash(), LD.CRASHED)
            LD.save(h.root, st)
            h.look()
            assert h.state["crashed"] == OLD and "closes right after its start" in said_by(linux.status, h.root)
            if works:
                linux.exited(h.root, "k", 0, linux.CRASH_SECS)
            h.server.offer(NEW, fresh(NEW))
            h.look()
            assert (h.state.get("state") == LD.READY) == (not works), h.state


def test_the_trial_is_not_about_another_discord():
    """`cinder --phoenix` took another one in the meantime: how that one ends changes neither the choice nor Cinder's copy."""
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        other = h.put("Downloads/phx/bin/discord-phoenix", program(NEWER, NOW), 0o755)
        linux.save_conf(h.root, dict(linux.load_conf(h.root), phoenix=other))
        for rc, secs in ((139, 2), (139, 2), (0, linux.CRASH_SECS)):
            linux.exited(h.root, "k", rc, secs)
        assert linux.load_conf(h.root)["phoenix"] == other and h.here() == NEW and h.beside() == [".cinder-phoenix.cinder-old"]


def test_but_not_to_one_that_no_longer_connects():
    with home(mode="auto", left=-1) as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        assert linux.exited(h.root, "k", 139, 2) == 0
        assert linux.exited(h.root, "k", 139, 2) == linux.EXIT_SAFE and h.here() == NEW      # (plugins off comes first)


@contextlib.contextmanager
def crashing(crashes=3, **kw):
    """The new one went in after the end of the old one, and crashes at its start."""
    with home(**{"mode": "auto", "left": -1, **kw}) as h, mock.patch.object(LD.time, "time", lambda: NOW), \
            mock.patch.object(LD, "tell", lambda *a: h.said.append(a)):
        swapped(h)
        for _ in range(crashes):
            assert linux.exited(h.root, "k", 139, 2) != linux.EXIT_RELAUNCH and h.here() == NEW
        yield h


def due(h):
    """As the launcher's check_due: was the state file made as old as the time between two looks?"""
    return abs(os.path.getmtime(LD.state_path(h.root)) - (NOW - LD.CHECK_EVERY)) < 2


def test_one_that_crashes_with_no_way_back_gives_way_to_the_next():
    with crashing() as h:
        assert h.state["crashed"] == NEW and due(h)
        h.server.offer(NEWER, fresh(NEWER))
        h.look()                                                    # (13 days before its own end)
        assert h.state["state"] == LD.READY and "yours doesn't work with Cinder" in h.said[-1][1], (h.state, h.said)
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEWER and "crashed" not in h.state
        for _ in range(3):                                          # neither does this one, and the one before it is no way back
            assert linux.exited(h.root, "another", 139, 2) != linux.EXIT_RELAUNCH and h.here() == NEWER
        assert h.state["crashed"] == NEWER and due(h)
        h.look()
        assert h.state["state"] == LD.TRIAL and h.state["error"] == LD.NO_NEWER, h.state


def test_one_that_crashes_is_replaced_by_a_tested_one_also_an_older_one():
    with crashing() as h:
        h.compat({"2.0.150": {**h.server.offer("2.0.150", fresh("2.0.150"), latest=False), "status": "ok", "built": NOW - DAY, "cinder": "1.0.0"}})
        h.look()
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == "2.0.150"
        h.look()                                                    # not back to the one that crashed
        assert h.state["state"] == LD.TRIAL and h.here() == "2.0.150"


def test_when_none_opens_nothing_says_that_discord_started():
    """The third crash has plugins off. What comes next is a start without Cinder, and the shell launcher says how that went."""
    with crashing(crashes=2) as h:
        said, slept = [], []
        say = lambda *a: said.append(a)  # noqa: E731
        assert linux.exited(h.root, "k", 139, 2, say, safe=True) == linux.EXIT_STOCK and said == []
        assert linux.read_stock(h.root) and not os.path.exists(os.path.join(h.root, "runtime", "told"))
        assert LD.no_better(h.root, linux, 143, say) is False and said == []            # (a logout)
        assert LD.no_better(h.root, linux, 139, say) is True
        title, body = said.pop()
        assert title == "This Discord doesn't work" and NEW in body and "also without Cinder. Cinder looks for another one" in body, body
        h.server.offer(NEWER, fresh(NEWER))
        with mock.patch.object(LD, "LET_START", 60), mock.patch.object(LD.time, "sleep", slept.append):
            h.look()                                                # no Discord runs that a download could slow down
        assert slept == [] and h.state["state"] == LD.READY
        h.mode("off")
        assert LD.no_better(h.root, linux, 139, say) is False and "--update in a terminal" in said.pop()[1]
    with home(mode="auto") as h:                                    # one that nothing is known about
        assert LD.no_better(h.root, linux, 139, lambda *a: said.append(a)) is False and said == []


def test_plugins_may_be_at_fault_after_two_crashes():
    with crashing(crashes=2) as h:
        assert "crashed" not in h.state and not due(h)
        assert linux.exited(h.root, "k", 0, linux.CRASH_SECS, safe=True) == 0      # with plugins off it runs
        assert h.state["state"] == "" and "crashed" not in h.state and h.beside() == []


def test_a_crash_with_plugins_off_that_was_said_once_is_not_looked_after_each_time():
    with crashing() as h:
        h.look()
        assert h.state["error"] == LD.NO_NEWER and not due(h)
        linux.exited(h.root, "k", 139, 2)
        assert not due(h)


def test_one_that_crashed_counts_again_once_it_runs_or_cinder_changes():
    for how in ("runs", "after the trial", "cinder"):
        with crashing() as h:
            h.server.offer(NEWER, fresh(NEWER))
            if how == "after the trial":                            # (it ran without Cinder meanwhile: the old one is gone)
                settled_state = h.state
                LD.settle(h.root, settled_state, h.folder, lambda *a: None)
                LD.save(h.root, settled_state)
            if how == "cinder":
                with mock.patch.object(linux, "patcher_hash", lambda: "another"):
                    h.look()
            else:
                linux.exited(h.root, "k", 0, linux.CRASH_SECS)
                assert NEW not in h.state["refused"], how
                h.look()
            assert "crashed" not in h.state and h.state["state"] != LD.READY, (how, h.state)


def test_notify_and_off_with_one_that_crashes():
    with crashing() as h:
        h.server.offer(NEWER, fresh(NEWER))
        h.mode("off")
        n = len(h.server.asked)
        h.look()
        assert len(h.server.asked) == n
        h.mode("notify")
        h.look()
        assert h.questions[-1][0] == "This Discord doesn't work with Cinder" and h.state["state"] == LD.READY, (h.questions, h.state)


def test_ninety_seconds_of_another_discord_prove_nothing_about_this_one():
    """`cinder --phoenix DIR` once, and back: how that one ran, and the look at its start, leave the note as it is."""
    with crashing() as h:
        other = h.put("Downloads/phx/bin/discord-phoenix", program(NEWER, NOW), 0o755)
        linux.save_conf(h.root, dict(linux.load_conf(h.root), phoenix=other))
        linux.exited(h.root, "k", 0, linux.CRASH_SECS)
        assert h.state["crashed"] == NEW and NEW in h.state["refused"]
        h.look()
        assert h.state["crashed"] == NEW
        linux.save_conf(h.root, dict(linux.load_conf(h.root), phoenix=h.binary))
        assert "it closes right after its start" in said_by(linux.status, h.root)


def test_status_names_no_command_when_there_is_no_newer_discord():
    with mock.patch.object(LD.time, "time", lambda: NOW):
        for left in (2, -1):
            with home(mode="auto", left=left) as h:
                h.server.offer(OLD, fresh(OLD))
                assert "get a new one" in said_by(linux.status, h.root)
                h.look()
                text = said_by(linux.status, h.root)
                assert LD.NO_NEWER in text and "get a new one" not in text, text
                assert "get a new one" not in said_by(linux.doctor, h.root)
                h.put("log", '{"step":"logging"} This build has expired')     # (what Discord writes once it has ended)
                with mock.patch.object(linux, "PHOENIX_LOG", os.path.join(h.t, "log")):
                    text = said_by(linux.doctor, h.root)
                    assert "  MISS  Discord (Phoenix): " in text and LD.NO_NEWER in text and "get a new one" not in text, text
                    assert "get a new one" not in said_by(linux.status, h.root)
        with home(mode="auto") as h:                     # another reason: a try by hand can help
            h.server.answer = b"rubbish"
            h.look()
            assert "get a new one" in said_by(linux.status, h.root)


def test_status_says_that_it_crashes():
    with crashing() as h:
        text = said_by(linux.status, h.root)
        assert "it closes right after its start" in text and "--update" in text, text
        assert "warn  Discord" in said_by(linux.doctor, h.root)


def test_an_exit_does_not_wait_for_a_download():
    with home() as h, LD.lock(h.root):
        LD.save(h.root, {"state": ""})
        t0 = time.monotonic()
        assert linux.exited(h.root, "k", 139, 2) == 0 and time.monotonic() - t0 < 5


@contextlib.contextmanager
def cut_at(at):
    """The computer goes off at a change of the disk's names: right before the first one (1), right after it (2), before the second (3)..."""
    count = [0]

    def cut(change):
        def cut_change(*a, **kw):
            count[0] += 1
            if count[0] * 2 - 1 == at:
                raise Killed
            change(*a, **kw)
            if count[0] * 2 == at:
                raise Killed
        return cut_change
    with contextlib.ExitStack() as undo:
        for name in ("rename", "replace", "remove", "rmdir"):
            undo.enter_context(mock.patch.object(os, name, cut(getattr(os, name))))
        yield


def cut_off(at, run):
    """Whether run() got that far."""
    try:
        with cut_at(at):
            run()
    except Killed:
        return True
    return False


def notes(h):
    return sorted(n for _, _, files in os.walk(os.path.dirname(h.folder)) for n in files if n.startswith("notes"))


def test_a_way_back_that_is_cut_short_anywhere():
    """The next start ends it, without a network, also when that one is cut short too. What the person put into both folders stays."""
    seen, at, more = set(), 0, True
    while more:
        at += 1
        for again in (0, 1, 2, 5, 8, 14):
            with home(mode="auto", left=5) as h, mock.patch.object(LD.time, "time", lambda: NOW), mock.patch.object(LD, "tell", lambda *a: h.said.append(a)):
                h.put("opt/cinder-phoenix/mine/notes-old", "mine")
                h.now += 3 * DAY                                         # (so that it is looked for)
                h.server.offer(NEW, fresh(NEW))
                h.look()
                assert h.start() == linux.EXIT_RELAUNCH
                h.put("opt/cinder-phoenix/mine/notes-new", "mine")
                linux.exited(h.root, "k", 139, 2)
                more = cut_off(at, lambda: linux.exited(h.root, "k", 139, 2))
                there = h.here() if os.path.isdir(h.folder) else None
                seen.add((there, h.state["state"]))
                # (install.sh: never the refused one in place of the one that works, nor that one deleted)
                assert there == NEW or h.state["refused"][NEW]["why"] == LD.CRASHED, (at, h.state)
                if again:
                    cut_off(again, h.start)
                n = len(h.server.asked)
                h.start()
                if h.here() == NEW:                                      # (cut short before anything was noted)
                    assert linux.exited(h.root, "k", 139, 2) in (0, linux.EXIT_RELAUNCH), at
                if h.here() == NEW:
                    assert linux.exited(h.root, "k", 139, 2) == linux.EXIT_RELAUNCH, at
                assert h.here() == OLD and h.state["state"] == "" and list(h.state["refused"]) == [NEW] and len(h.server.asked) == n, (at, again, h.state)
                assert linux.install_conf(h.root)["discord_build"] == OLD and linux.load_conf(h.root)["phoenix"] == h.binary
                h.look()                                                 # (what was left goes, and that one isn't loaded again)
                assert notes(h) == ["notes-new", "notes-old"] and h.beside() == ["cinder-phoenix.kept"] and h.here() == OLD, (at, again, h.beside())
    assert seen >= {(NEW, LD.TRIAL), (NEW, LD.SWAPPING), (None, LD.SWAPPING), (OLD, LD.SWAPPING), (OLD, "")}, seen


def test_a_way_back_that_can_not_be_done_yet_is_tried_again():
    for stuck in (1, 2):
        with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
            swapped(h)
            real, count = os.rename, [0]

            def rename(a, b, **kw):
                count[0] += 1
                if count[0] == stuck:
                    raise OSError(errno.EBUSY, "made up")
                real(a, b, **kw)
            linux.exited(h.root, "k", 139, 2)
            with mock.patch.object(os, "rename", rename):
                assert linux.exited(h.root, "k", 139, 2) == linux.EXIT_SAFE
            assert h.here() == NEW and h.state["state"] == LD.TRIAL and not h.state["refused"] and h.start() == 0, h.state
            assert linux.exited(h.root, "k", 139, 2) == linux.EXIT_RELAUNCH and h.here() == OLD


def test_an_old_one_that_was_deleted_in_part_does_not_come_back():
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        os.remove(os.path.join(LD.aside(h.folder), "bin", "discord-phoenix"))
        assert linux.EXIT_RELAUNCH not in [linux.exited(h.root, "k", 139, 2) for _ in range(3)] and h.here() == NEW and h.state["crashed"] == NEW


def test_a_way_back_without_the_old_one():
    """It was cut short before the first rename, and a part of the old one was deleted since: the one that is there stays."""
    with home(mode="auto") as h, mock.patch.object(LD.time, "time", lambda: NOW):
        swapped(h)
        linux.exited(h.root, "k", 139, 2)
        assert cut_off(5, lambda: linux.exited(h.root, "k", 139, 2)) and h.here() == NEW and h.state["state"] == LD.SWAPPING, h.state
        os.remove(os.path.join(LD.aside(h.folder), "bin", "discord-phoenix"))
        assert h.start() == 0 and h.here() == NEW and h.state["state"] == "" and "trial" not in h.state
        assert os.path.isfile(linux.load_conf(h.root)["phoenix"])


def test_a_start_finds_the_app_between_two_renames():
    """Whatever the state says: install.sh of an earlier Cinder wrote none."""
    for state in ({}, {"state": ""}, {"state": LD.TRIAL, "trial": {"version": NEW, "from": OLD, "crashes": 2}}):
        with home() as h:
            LD.save(h.root, state)
            os.rename(h.folder, LD.aside(h.folder))
            assert h.start() == 0 and h.here() == OLD and h.beside() == [] and h.server.asked == []


# ---------------------------------------------------------------- a new one that somebody put in (install.sh swap_note)

def write_list(folder):
    """What the download put there, as install.sh save_phoenix_list writes it."""
    lines = LD.contents(folder)
    with open(os.path.join(folder, LD.FILES), "wb") as f:
        f.writelines(sorted(lines))


def by_hand(h, version=NEW, before=OLD, renames=2, **state):
    """As install_phoenix does it, up to that rename."""
    new = {"version": version, "from": before, "end": NOW + 13 * DAY, "old_end": h.built + LD.LIFE}
    LD.save(h.root, {**h.state, "state": LD.SWAPPING, "ready": new, **state})
    write_list(h.folder)
    if renames > 0:
        os.rename(h.folder, LD.aside(h.folder))
    if renames > 1:
        h.put("opt/cinder-phoenix/bin/discord-phoenix", program(version, NOW - DAY), 0o755)
        h.put("opt/cinder-phoenix/discord-packaging.json", "{}")
        write_list(h.folder)
        h.put("opt/cinder-phoenix/.cinder-phoenix", f"{version}\nstable\n")


def test_one_that_was_put_in_by_hand_is_on_trial_too():
    for works in (False, True):
        with home(mode="off", left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            by_hand(h)
            assert h.start() == linux.EXIT_RELAUNCH and h.state["state"] == LD.TRIAL and h.here() == NEW and "ready" not in h.state
            assert h.beside() == [".cinder-phoenix.cinder-old"] and not h.said                    # (nothing the person doesn't know)
            if works:
                linux.exited(h.root, "k", 0, linux.CRASH_SECS)
                assert h.here() == NEW and h.beside() == [] and h.state["state"] == ""
            else:
                assert [linux.exited(h.root, "k", 139, 2) for _ in range(2)] == [0, linux.EXIT_RELAUNCH] and h.here() == OLD and h.beside() == []
                assert LD.left_out(h.root, linux, h.binary, OLD, NOW) == {NEW: LD.CRASHED} and h.server.asked == []


def test_an_install_that_is_cut_short():
    """Before its first rename and between the two. The one before stays, and one that is still tried stays on trial."""
    for renames in (0, 1):
        with home(left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            by_hand(h, renames=renames)
            assert h.start() == 0 and h.here() == OLD and h.beside() == [] and h.state["state"] == "" and "ready" not in h.state
    for crashes in (0, 2):
        with home(left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):
            by_hand(h)
            h.start()
            by_hand(h, NEWER, renames=0, trial={**h.state["trial"], "crashes": crashes})
            assert h.start() == 0 and h.here() == NEW and h.state["state"] == LD.TRIAL and "ready" not in h.state
            assert linux.EXIT_RELAUNCH in [linux.exited(h.root, "k", 139, 2) for _ in range(2 - crashes or 1)] and h.here() == OLD


def test_a_download_that_waited_goes_when_somebody_put_one_in():
    with home(mode="auto") as h:
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert h.beside() == [".cinder-phoenix.cinder-next"]
        by_hand(h, NEWER)
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEWER and h.beside() == [".cinder-phoenix.cinder-old"]


def test_another_choice_after_the_install_stays():
    with home() as h:
        by_hand(h)
        other = h.put("phx/bin/discord-phoenix", program(NEWER, NOW), 0o755)
        linux.save_conf(h.root, dict(linux.load_conf(h.root), phoenix=other))
        h.start()
        assert linux.load_conf(h.root)["phoenix"] == other and h.state["state"] == LD.TRIAL


def test_one_that_crashes_and_was_never_on_trial_gives_way_too():
    """The first Discord of an install, say: nothing could go back in for it, and `cinder --update` found nothing to do."""
    with home(mode="auto", left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):
        assert [linux.exited(h.root, "k", 139, 2, safe=s) for s in (False, False)] == [0, linux.EXIT_SAFE] and "crashed" not in h.state
        said = []                                                    # (nor does it say that Discord started: the launcher sees that)
        assert linux.exited(h.root, "k", 139, 2, lambda *a: said.append(a), safe=True) == linux.EXIT_STOCK and said == []
        assert h.state["crashed"] == OLD and due(h) and "closes right after its start" in said_by(linux.status, h.root)
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert h.start() == linux.EXIT_RELAUNCH and h.here() == NEW and "crashed" not in h.state
    with home(mode="off", left=10) as h, mock.patch.object(LD.time, "time", lambda: NOW):     # (another Cinder doesn't help either)
        for cinder in ("one", "another"):
            with mock.patch.object(linux, "patcher_hash", return_value=cinder):
                for safe in (False, False, True):
                    linux.exited(h.root, cinder, 139, 2, safe=safe)
                assert LD.crashed(LD.load(h.root), OLD, cinder), h.state
    with home(own=False) as h:                                           # (somebody else's Discord)
        for safe in (False, False, True):
            linux.exited(h.root, "k", 139, 2, safe=safe)
        assert not os.path.exists(LD.state_path(h.root))


def test_a_new_discord_that_runs_ends_the_trial():
    with home(mode="auto") as h:
        swapped(h)
        assert h.beside() == [".cinder-phoenix.cinder-old"]
        h.look()
        assert h.beside() == [".cinder-phoenix.cinder-old"]            # nothing runs yet
        with mock.patch.object(LD, "running_for", return_value=linux.CRASH_SECS):
            h.look()
        assert h.beside() == [] and h.state["state"] == "" and h.here() == NEW


def settled(h):
    with mock.patch.object(LD, "running_for", return_value=linux.CRASH_SECS):
        h.look()


def test_a_new_discord_brings_the_list_of_its_files():
    """What install.sh writes for a download, so that both know what is Cinder's to delete."""
    script = os.path.join(PATCHER, "..", "install", "install.sh")
    with open(script, encoding="utf-8") as f:
        text = f.read()
    theirs = text[text.index("phoenix_list() {"):]
    theirs = theirs[:theirs.index("\n}\n") + 3]
    with home(mode="auto") as h:
        swapped(h)
        with open(os.path.join(h.folder, LD.FILES), "rb") as f:
            ours = f.read()
        os.symlink("bin", os.path.join(h.folder, "a link"))
        os.mkdir(os.path.join(h.folder, "ö dir"))
        out = os.path.join(h.t, "list")
        assert subprocess.run(["sh", "-c", theirs + 'phoenix_list "$1" "$2"', "sh", h.folder, out]).returncode == 0
        with open(out, "rb") as f:
            now = f.read()
        assert b"".join(sorted(LD.contents(h.folder))) == now
        assert set(now.splitlines()) - set(ours.splitlines()) == {b"link ./a link\tbin", "dir ./ö dir".encode()} and b" ./bin/discord-phoenix\n" in ours


def test_a_persons_files_in_the_old_app_are_kept():
    for known in (True, False):
        with home(mode="auto") as h:
            if known:
                with open(os.path.join(h.folder, LD.FILES), "wb") as f:
                    f.writelines(sorted(LD.contents(h.folder)))
            time.sleep(0.05)   # (file times move in steps of some milliseconds: later than the install)
            h.put("opt/cinder-phoenix/mine/notes", "mine")
            h.put("opt/cinder-phoenix.kept/x", "from before")
            h.put("opt/cinder-phoenix.old/x", "a copy of the person's own")
            swapped(h)
            settled(h)
            kept = h.folder + ".kept-2"
            assert h.beside() == ["cinder-phoenix.kept", "cinder-phoenix.kept-2", "cinder-phoenix.old"], known
            found = sorted(os.path.relpath(os.path.join(d, n), kept) for d, _, files in os.walk(kept) for n in files)
            assert found == (["mine/notes"] if known else ["bin/discord-phoenix", "discord-packaging.json", "mine/notes"])
            assert kept in h.said[-1][1] and h.here() == NEW and h.state["state"] == ""


def test_an_old_app_without_a_list_goes_when_nothing_was_changed():
    with home(mode="auto") as h:
        time.sleep(0.05)   # the marker is the last file of an install: clearly later than the others, however coarse the clock
        os.utime(os.path.join(h.folder, LD.MARKER))
        time.sleep(0.05)
        swapped(h)
        assert not os.path.exists(os.path.join(LD.aside(h.folder), LD.FILES))
        settled(h)
        assert h.beside() == [] and "kept" not in str(h.said)


def test_an_app_with_another_disk_in_it_stays():
    with home(mode="auto") as h:
        swapped(h)
        with mock.patch.object(LD.buildinfo, "mounted_in", return_value=True):
            settled(h)
        assert h.beside() == [".cinder-phoenix.cinder-old"] and LD.marker(LD.aside(h.folder)) and h.here() == NEW


def test_how_long_it_runs():
    with home() as h:
        assert LD.running_for(h.folder) == 0
        p = runs(h.folder)
        try:
            time.sleep(1.1)
            assert 1 <= LD.running_for(h.folder) < 40
        finally:
            p.kill()
            p.communicate()


# ---------------------------------------------------------------- builds known not to work

def test_a_bad_build_pauses_cinder_also_in_a_discord_cinder_did_not_download():
    rid = "2.0.20270101000000.100"
    for own in (True, False):
        with home(own=own, mode="off", left=10) as h:
            paused = os.path.join(h.root, "paused")
            h.look()
            assert not os.path.exists(paused)
            h.compat({OLD: {"status": "bad", "release": rid}})
            h.look()
            h.look()
            with open(paused) as f:
                build, binary = f.read().split("\n")[:2]
            assert build == (OLD if own else rid) and binary == linux.stamp(h.binary, h.binary).split("|")[0]
            assert len(h.said) == 1 and "without Cinder" in h.said[0][1]
            h.compat({OLD: {"status": "ok", "cinder": "2.0.0", "release": rid}})        # (fixed, but not in this Cinder)
            h.look()
            assert os.path.exists(paused)
            for back, unlisted, lifted in (({OLD: {"status": "ok", "cinder": "1.0.0", "release": rid}}, "pause", True), ({}, "pause", False), ({}, "try", True)):
                h.put("data/paused", f"{build}\n{binary}\n")
                h.compat(back, unlisted)
                h.look()
                assert os.path.exists(paused) != lifted, (back, unlisted)


def test_a_bad_build_is_replaced_at_any_time():
    with home(mode="auto", left=10) as h:
        h.compat({OLD: {"status": "bad"}})
        h.server.offer(NEW, fresh(NEW))
        h.look()
        assert h.state["ready"]["version"] == NEW


# ---------------------------------------------------------------- unpacking for real, and what the user reads

def test_the_real_decoders():
    if not shutil.which("node"):
        raise unittest.SkipTest("node makes the brotli stream")
    data = b"Discord" * 100000
    packed = subprocess.run(["node", "-e", "process.stdin.pipe(require('zlib').createBrotliCompress()).pipe(process.stdout)"],
                            input=data, stdout=subprocess.PIPE, check=True).stdout
    assert subprocess.run(LD.decoder("/nowhere/x"), input=packed, stdout=subprocess.PIPE, check=True).stdout == data
    assert subprocess.run(LD.decoder("/nowhere/x"), input=packed[:-9], capture_output=True).returncode != 0


def test_tell_falls_back_to_a_window():
    with tempfile.TemporaryDirectory() as t:
        for name, rc in (("zenity", 0), ("notify-send", 1)):
            with open(os.path.join(t, name), "w") as f:
                f.write(f'#!/bin/sh\necho "{name} $*" >>"{t}/log"\nexit {rc}\n')
            os.chmod(os.path.join(t, name), 0o755)
        with mock.patch.dict(os.environ, {"PATH": t + ":" + os.environ["PATH"], "DISPLAY": ":9"}):
            LD.tell("Title", "Body")
            end = time.monotonic() + 10
            while "zenity" not in open(os.path.join(t, "log")).read() and time.monotonic() < end:
                time.sleep(0.05)
            log = open(os.path.join(t, "log")).read()
            assert "notify-send -a Cinder -i dev.inimi.Cinder Title Body" in log and "zenity --info" in log
            assert LD.ask("Title", "Body", "Download") is True
        with mock.patch.dict(os.environ, {"PATH": t}), mock.patch.object(LD, "_screen", return_value=False):
            assert LD.ask("Title", "Body", "Download") is None
        for rc, answer in ((1, False), (5, False), (255, None)):       # no, nobody answered, a window that never opened
            with open(os.path.join(t, "zenity"), "w") as f:
                f.write(f"#!/bin/sh\nexit {rc}\n")
            with mock.patch.dict(os.environ, {"PATH": t, "DISPLAY": ":9"}):
                assert LD.ask("Title", "Body", "Download") is answer, rc


def test_a_window_goes_when_what_it_says_is_over():
    """Stand-ins that stay open like the real windows, by the arguments that tell() gives them.
    Cinder looks for its windows among all processes of the user, and another test file can install or uninstall at the same time.
    So the titles here are this run's own: nobody else closes these windows."""
    ready, ended = (f"{title} ({os.getpid()})" for title in (LD.READY_TITLE, LD.ENDED_TITLE))

    def opened(t, count, started):
        end, found = time.monotonic() + 20, []
        while time.monotonic() < end:
            for p in started:   # (their parent is this test: one that ended stays in /proc until it is looked at)
                p.poll()
            found = [n for n in os.listdir(t) if n.startswith("up.") and os.path.isdir("/proc/" + n[3:])]
            if len(found) == count:
                break
            time.sleep(0.05)
        return len(found)
    for program_name in ("zenity", "kdialog"):
        with home(mode="auto", left=-1) as h, tempfile.TemporaryDirectory() as t:
            with open(os.path.join(t, program_name), "w") as f:
                f.write(f"#!{sys.executable}\nimport os, time\nopen(os.path.join({t!r}, 'up.%d' % os.getpid()), 'w').close()\ntime.sleep(60)\n")
            os.chmod(os.path.join(t, program_name), 0o755)
            os.symlink(shutil.which("cat") or "/bin/cat", os.path.join(t, "cat"))   # (what unpacks the package here)
            real, started = subprocess.Popen, []

            def popen(*a, **kw):
                started.append(real(*a, **kw))
                return started[-1]

            def left_open(count):
                return opened(t, count, started) == count
            try:
                with mock.patch.dict(os.environ, {"PATH": t, "DISPLAY": ":9"}), mock.patch.object(LD.subprocess, "Popen", popen), \
                        mock.patch.multiple(LD, READY_TITLE=ready, ENDED_TITLE=ended):
                    LD.tell(ready, "Quit Discord.", True)
                    LD.tell("No room for a new Discord", "It needs more.")
                    assert left_open(2)
                    LD.tell(ready, "Quit Discord.", True)    # again: one window, not two
                    time.sleep(0.5)
                    assert left_open(2)
                    h.server.offer(NEW, fresh(NEW))
                    with mock.patch.object(LD, "in_use", lambda *a: False):
                        h.look()
                        assert h.start() == linux.EXIT_RELAUNCH
                    time.sleep(0.5)
                    assert left_open(1)                                         # what is about something else stays
                    LD.tell(ended, "Yours ended.", True)
                    assert left_open(2)
                    linux.close_discords_windows()                              # (an uninstall, and an install)
                    time.sleep(0.5)
                    assert left_open(1)
            finally:
                for p in started:
                    p.kill()
                    p.wait()


def test_a_notification_that_hangs_holds_nothing_up():
    notify = runpy.run_path(linux.__file__)["notify"]      # (other test files silence linux.notify for the whole run)
    with tempfile.TemporaryDirectory() as t:
        with open(os.path.join(t, "notify-send"), "w") as f:
            f.write("#!/bin/sh\nexec tail -f /dev/null\n")
        os.chmod(os.path.join(t, "notify-send"), 0o755)
        with mock.patch.dict(os.environ, {"PATH": t + ":" + os.environ["PATH"], "DISPLAY": "", "WAYLAND_DISPLAY": ""}), \
                mock.patch.object(LD, "NOTIFY_SECS", 0.5), mock.patch.dict(notify.__globals__, {"NOTIFY_SECS": 0.5}):
            for say in (LD.tell, notify):
                t0 = time.monotonic()
                say("Title", "Body")
                assert 0.4 < time.monotonic() - t0 < 10


def said_by(fn, *a):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        fn(*a)
    return out.getvalue()


def test_status_and_doctor_say_when_it_ends():
    with mock.patch.object(LD.time, "time", lambda: NOW):
        with home(left=10) as h:
            assert "works until" in said_by(linux.status, h.root) and "in 10 days" in said_by(linux.doctor, h.root)
        with home(left=-1) as h:
            text = said_by(linux.status, h.root)
            assert "ENDED on" in text and "--update" in text and "warn  Discord" in said_by(linux.doctor, h.root)
        with home(left=2, own=False) as h:
            text = said_by(linux.status, h.root)
            assert "where you got it" in text and "get a new one: quit" not in text


def test_status_has_the_version_of_a_discord_that_cinder_downloaded():
    """The program itself only has a release id."""
    with home() as h:
        only_id = "Discord build 2.0.20270101000000.100\n"
        assert only_id in said_by(linux.status, h.root)      # no list says that this is the downloaded one
        with open(os.path.join(h.folder, LD.FILES), "wb") as f:
            f.writelines(sorted(LD.contents(h.folder)))
        assert f"Discord build {OLD} (2.0.20270101000000.100)\n" in said_by(linux.status, h.root)
        h.put("opt/cinder-phoenix/bin/discord-phoenix", program(OLD, h.built) + b"another", 0o755)
        assert only_id in said_by(linux.status, h.root)
    with home(own=False) as h:
        assert "Discord build 2.0.20270101000000.100\n" in said_by(linux.status, h.root)


def test_what_to_do_without_an_install():
    with tempfile.TemporaryDirectory() as t:
        os.chmod(t, 0o700)
        with mock.patch.object(linux, "REPO", os.path.join(t, "bundle")):
            text = said_by(linux.status, t)
            assert linux.INSTALL_COMMAND in text and "install-linux.sh" not in text
            with contextlib.suppress(SystemExit):
                linux.update(t)
        assert "install-linux.sh" in said_by(linux.status, t)      # (from a checkout)


# ---------------------------------------------------------------- the launcher script

SPY = """#!/bin/sh
case "$1" in *buildinfo.py) cat >/dev/null; exit 0 ;; esac
[ "$2" = --handed-over ] && exit 0   # (after each Discord that ended at once)
echo "$2 $3 $4" >>"$T/calls"
[ "$2" = --discord-start ] && { echo '{"state": "trial"}' >"$T/data/discord.json"; exit 6; }
[ "$2" = --exited ] && [ -f "$T/back" ] && { rm "$T/back"; exit 6; }
exit 0
"""


def launch(h, state=None, end=None, age=0, discord="exit 0", wait=None, **consts):
    """The calls the real launcher script makes with a stand-in linux.py and Discord."""
    h.put("spy", SPY, 0o755)
    h.put("discord", f'#!/bin/sh\necho discord >>"$T/calls"\n{discord}\n', 0o755)
    conf = {**linux.load_conf(h.root), "python": os.path.join(h.t, "spy"), "phoenix": os.path.join(h.t, "discord")}
    with contextlib.ExitStack() as stack:
        for k, v in consts.items():
            stack.enter_context(mock.patch.object(linux, k, v))
        launcher = linux.write_launcher(conf, h.root)
    h.put("data/runtime/stamp", linux.stamp(conf["phoenix"], conf["runtime"]))
    h.put("data/runtime/libcinder.so", "")
    h.put("data/runtime/vp-symbols.json", "{}")
    if state is not None:
        t = time.time() - age
        os.utime(h.put("data/discord.json", json.dumps({"state": state}, indent=1)), (t, t))
    if end is not None:
        h.put("data/runtime/discord-end", f"{end}\n")
    t0 = time.monotonic()
    r = subprocess.run(["sh", launcher], env={**os.environ, "T": h.t, "PATH": os.environ["PATH"]}, stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
    took = time.monotonic() - t0
    stop = time.monotonic() + (wait or 1)
    while time.monotonic() < stop:
        time.sleep(0.05)
    with open(os.path.join(h.t, "calls")) as f:
        return [x.split() for x in f.read().splitlines()], r.returncode, took


def test_the_launcher_looks_every_6_hours_and_at_every_start_after_the_end():
    later = int(time.time()) + 9999
    for state, end, age, due in ((None, None, 0, True), ("", later, 60, False), ("", None, 60, False), ("", later, 7 * 3600, True),
                                 ("", 1000, 60, True), ("", "rubbish", 60, False), ("", later, -7 * DAY, True)):   # (last: the clock was wrong)
        with home() as h:
            calls, rc, _ = launch(h, state, end, age)
            assert rc == 0 and (["--update-check"] in calls) == due and ["discord"] in calls and ["--discord-start"] not in calls, (state, end, age)


def test_the_launcher_puts_a_ready_discord_in_first():
    for state in (LD.READY, LD.SWAPPING):
        with home() as h:
            calls, rc, _ = launch(h, state, int(time.time()) + 9999)
            assert calls == [["--discord-start"], ["discord"]] and rc == 0


def test_the_launcher_has_a_lost_discord_looked_for():
    """Cut short between two renames: the program is gone, and the state says nothing of it."""
    with home() as h:
        launch(h, "", int(time.time()) + 9999)
        os.remove(os.path.join(h.t, "calls"))
        os.rename(os.path.join(h.t, "discord"), os.path.join(h.t, "aside"))
        h.put("spy", SPY.replace("exit 6; }", 'mv "$T/aside" "$T/discord"; exit 0; }', 1), 0o755)
        r = subprocess.run(["sh", os.path.join(h.t, "bin", "cinder")], env={**os.environ, "T": h.t}, stdin=subprocess.DEVNULL, timeout=60)
        with open(os.path.join(h.t, "calls")) as f:
            assert f.read().split() == ["--discord-start", "discord"] and r.returncode == 0


def test_the_launcher_starts_again_when_the_old_one_is_back():
    with home() as h:
        h.put("back", "")
        calls, _, _ = launch(h, LD.TRIAL, int(time.time()) + 9999, discord='[ -f "$T/back" ] && exit 9; exit 0')
        assert [c[0] for c in calls] == ["discord", "--exited", "discord"]


def test_the_launcher_looks_while_discord_runs():
    later = int(time.time()) + 9999
    with home() as h:                                # on trial: once it has run for a while
        calls, _, took = launch(h, LD.TRIAL, later, discord="sleep 7", CRASH_SECS=0)
        assert [c[0] for c in calls][:2] == ["discord", "--exited"] and calls[1][-1] == "0" and took < 12
    with home() as h:                                # else only when a look is due, and it ends with Discord
        calls, _, _ = launch(h, "", later, discord="sleep 7", LOOK_EVERY=0)
        assert [c[0] for c in calls] == ["discord"]
    with home() as h:
        calls, _, _ = launch(h, "", later, discord='touch -d "7 hours ago" "$T/data/discord.json"; sleep 7', wait=7, LOOK_EVERY=0)
        assert [c[0] for c in calls] == ["discord", "--update-check"]


def in_session(sid):
    """The programs of this session that run, and the files they hold."""
    found = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        with contextlib.suppress(OSError, ValueError):
            with open(f"/proc/{pid}/stat") as f:
                state, _, _, its = f.read().rpartition(")")[2].split()[:4]
            if int(its) == sid and state not in ("Z", "X"):
                found[pid] = [os.readlink(f"/proc/{pid}/fd/{fd}") for fd in os.listdir(f"/proc/{pid}/fd")]
    return found


def test_the_look_leaves_nothing_behind():
    """No program, lock or terminal is held once Discord has ended, also when the launcher itself was killed before."""
    for killed in (False, True):
        with home() as h:
            launch(h, "", int(time.time()) + 9999, discord=': >"$T/up"; sleep 3', LOOK_EVERY=0 if killed else 60)
            os.remove(os.path.join(h.t, "up"))
            os.remove(os.path.join(h.root, "runtime", "stamp"))          # (so that this start takes the lock)
            with open(os.path.join(h.t, "terminal"), "w") as out:
                p = subprocess.Popen(["sh", os.path.join(h.t, "bin", "cinder")], env={**os.environ, "T": h.t}, stdin=subprocess.DEVNULL,
                                     stdout=out, stderr=out, start_new_session=True)
            stop = time.monotonic() + 20
            while not os.path.exists(os.path.join(h.t, "up")) and time.monotonic() < stop:
                time.sleep(0.05)
            time.sleep(0.3)
            programs = in_session(p.pid)
            looks = [f for pid, f in programs.items() if os.path.join(h.t, "terminal") not in f]
            assert len(looks) == 2, programs                             # (the loop and its sleep)
            assert os.path.exists(os.path.join(h.root, "runtime", "start.lock"))
            assert not any(name.endswith("start.lock") for files in programs.values() for name in files), programs
            if killed:
                p.kill()
            p.wait(timeout=30)
            stop = time.monotonic() + (20 if killed else 2)
            while in_session(p.pid) and time.monotonic() < stop:
                time.sleep(0.1)
            assert not in_session(p.pid), killed


def with_installer(h):
    """install.sh as an install leaves it in the data folder, and a release it can ask: curl reads the signed manifest from a
    file. Returns the folder with that curl."""
    from test_linux_check_deadline import KEY, SEED, sign_release   # (a made-up release key)
    with open(os.path.join(os.path.dirname(PATCHER), "install", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    pinned = sign_release.pin_in(text, "release_key")
    h.put("data/install.sh", text[:pinned.start(1)] + KEY + text[pinned.end(1):])
    h.put("data/.cinder-folder", "")
    with open(os.path.join(h.root, "install.conf"), "a") as f:
        f.write(f"version=1.0.0+abc\nphoenix={h.binary}\n")
    manifest = "cinder\t1\nversion\t1.0.0\nbuild\t1.0.0+abc\nsystem\tlinux\n" + "".join(
        f"compat\tlinux-{a}\t{v}\tok\t1.0.0\n" for a in ("x86_64", "aarch64") for v in (OLD, NEW))
    h.put("manifest", manifest)
    h.put("manifest.sig", sign_release.signature(SEED, manifest.encode(), b"cinder-release-text"))
    h.put("bin/curl", """#!/bin/sh
case " $* " in *" --version "*) exit 0 ;; esac
f=manifest
for x; do case $x in *.sig) f=manifest.sig ;; esac; done
while [ $# -gt 1 ]; do case $1 in -o) out=$2 ;; esac; shift; done
echo "$f" >>"$T/asked"
cat "$T/$f" >"${out:-/dev/stdout}"
""", 0o755)
    return os.path.join(h.t, "bin")


def test_swap_crash_and_way_back_with_the_real_programs():
    """The real launcher and linux.py: a new Discord goes in, ends with an error twice, and the old one starts again."""
    swap_crash_and_way_back()


def test_the_check_before_a_start_keeps_the_way_back():
    """The same with the installer's copy there: the launcher asks it about the new Discord (--check-update) before its first start."""
    swap_crash_and_way_back(installer=True)


def swap_crash_and_way_back(installer=False):
    with open(program_of("sh"), "rb") as f:                # (ends at once: nothing to read)
        good = f.read()
    with open(program_of("false"), "rb") as f:
        broken = f.read()
    now = int(time.time())
    with home(mode="auto") as h:
        h.now = now
        h.put("opt/cinder-phoenix/bin/discord-phoenix", program(OLD, now - 12 * DAY, good), 0o755)
        h.server.offer(NEW, package(program(NEW, now - DAY, broken)))
        with mock.patch.object(linux, "scanner_binary", lambda env=True: os.environ["CINDER_SCAN"]), \
                mock.patch.dict(os.environ, {"CINDER_SCAN": h.put("scan", "#!/bin/sh\nexit 1\n", 0o755)}):
            linux.symbol_map(h.binary, os.path.join(h.root, "symbols-cache.json"))
            h.look()
            assert h.state["state"] == LD.READY, h.state
            launcher = linux.write_launcher(linux.load_conf(h.root), h.root)
            env = {**os.environ, "CINDER_DATA_DIR": h.root, "PATH": os.environ["PATH"], "https_proxy": "http://127.0.0.1:9", "DISPLAY": "",
                   "WAYLAND_DISPLAY": "", "XDG_DATA_HOME": os.path.join(h.t, "xdg")}
            if installer:
                env.update(T=h.t, HOME=h.t, PATH=with_installer(h) + ":" + env["PATH"])

            def start():
                return subprocess.run(["sh", launcher], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
            first = start()
            assert first.returncode == 1 and h.here() == NEW and h.state["state"] == LD.TRIAL, (first, h.state)
            assert h.here(LD.aside(h.folder)) == OLD, (first, h.beside())
            if installer:
                with open(os.path.join(h.root, "launcher.log")) as f:
                    assert f"Discord {NEW} is supported by Cinder 1.0.0" in f.read()
            second = start()
            assert second.returncode == 0 and h.here() == OLD and h.beside() == [], (second, h.state)
            assert list(h.state["refused"]) == [NEW] and h.state["state"] == "", h.state


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
            except unittest.SkipTest as e:
                print("skip", name, e)
                continue
            print("ok  ", name)
