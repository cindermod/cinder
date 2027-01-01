"""The release check before a start (install.sh --check-update, #334) when the network doesn't answer:
the real launcher script and the real installer, with stand-ins for curl, wget, the scan, Discord and
notify-send, in a temp home. Linux only; no request leaves the machine.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_check_deadline.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import base64, contextlib, io, os, subprocess, sys, tempfile, time, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [PATCHER] + [os.path.join(os.path.dirname(PATCHER), d) for d in ("launcher", "install")]
import linux, sign_release  # noqa: E402

LINK = "discord://-/channels/1/2"
SECS = 4        # the deadline here (CHECK_NET_SECS)
MANIFEST = "cinder\t1\nversion\t1.0.0\nbuild\t1.0.0\nsystem\tlinux\n" + "".join(
    f"compat\tlinux-{a}\t2.0.1\tok\t1.0.0\nunlisted\tlinux-{a}\tpause\n" for a in ("x86_64", "aarch64"))
SEED = os.urandom(32)       # a made-up release key
KEY = "ssh-ed25519 " + base64.b64encode(b"".join(len(x).to_bytes(4, "big") + x for x in (
    b"ssh-ed25519", sign_release.ed25519.public_key(SEED)))).decode()
SCAN = """#!/bin/sh
# The launcher runs the log cleaner with the same interpreter as the scan.
if [ "$1" = "$PATCHER/buildinfo.py" ]; then exec "$PYTHON" "$@"; fi
[ "$1" = "$PATCHER/linux.py" ] && [ "$2" = --scan-only ] || exit 0
echo scan >>"$T/log"
[ "$(cat "$T/result")" = ok ] || exit 1
: >"$T/data/runtime/libcinder.so"; echo "{}" >"$T/data/runtime/vp-symbols.json"
printf '%s|%s' "$(stat -Lc '%s %Y %i' "$T/phoenix/discord")" "$(stat -Lc '%s %Y %i' "$T/libcinder.so")" >"$T/data/runtime/stamp"
"""
DISCORD = """#!/bin/sh
how=stock; case "${LD_PRELOAD:-}" in *libcinder.so*) how=cinder ;; esac
unset LD_PRELOAD
echo "discord $how $*" >>"$T/log"
"""
STALL = "sleep 60"
TRICKLE = "while :; do printf x; sleep 0.2; done"
FAIL = "exit 6"
# curl and wget: the answers per host in $T/cinder and $T/discord; -o or -O names the file.
NET = """#!/bin/sh
case " $* " in *" --version "*) exit 0 ;; esac   # (install.sh asks whether wget knows its options)
echo "net $(basename "$0") $*" >>"$T/net"
for x; do case $x in https://cinder*) a=cinder url=$x ;; https://discord*) a=discord url=$x ;; esac; done
while [ $# -gt 1 ]; do case $1 in -o | -O) out=$2 ;; esac; shift; done
. "$T/$a.net" >"$out"
"""


class World:
    def __init__(self, tmp, secs=SECS):
        self.tmp = tmp
        data = os.path.join(tmp, "home/.local/share/cinder")      # where the installer looks
        for d in ("bin", os.path.join(data, "runtime"), "phoenix", "tmp"):
            os.makedirs(os.path.join(tmp, d))
        os.chmod(data, 0o700)      # (HOME is another one here, so it counts as a custom folder)
        os.symlink(data, os.path.join(tmp, "data"))
        for name, text in {"phoenix/discord": DISCORD, "python": SCAN, "libcinder.so": "", "result": "ok",
                           "phoenix/discord-packaging.json": "{}", "bin/curl": NET, "bin/wget": NET,
                           "bin/notify-send": '#!/bin/sh\necho "notify $6" >>"$T/log"\n'}.items():
            self.write(name, text)
        with open(os.path.join(os.path.dirname(PATCHER), "install", "install.sh"), encoding="utf-8") as f:
            sh = f.read()
        assert "\nCHECK_NET_SECS=10 " in sh
        pinned = sign_release.pin_in(sh, "release_key")
        sh = sh[:pinned.start(1)] + KEY + sh[pinned.end(1):]
        self.write("data/install.sh", sh.replace("\nCHECK_NET_SECS=10 ", f"\nCHECK_NET_SECS={secs} "))
        self.write("data/install.conf", f"version=1.0.0\nphoenix={self.path('phoenix')}\ndiscord_build=2.0.0\n")
        self.launcher = linux.write_launcher({"python": self.path("python"), "cli": os.path.join(PATCHER, "linux.py"), "phoenix": self.path("phoenix/discord"),
                                              "runtime": self.path("libcinder.so"), "launcher": self.path("home/cinder")}, data)

    def path(self, name):
        return os.path.join(self.tmp, name)

    def write(self, name, text=""):
        with open(self.path(name), "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(self.path(name), 0o755)

    def net(self, cinder, discord=FAIL):
        self.write("cinder.net", cinder + "\n")
        self.write("discord.net", discord + "\n")

    def tools(self, *without):
        """A PATH of links to what is there, without some programs."""
        for d in ("/usr/bin", "/bin"):
            for n in os.listdir(d):
                if n not in ("curl", "wget", "zenity", "kdialog", *without) and not os.path.lexists(self.path("bin/" + n)):
                    with contextlib.suppress(OSError):
                        os.symlink(f"{d}/{n}", self.path("bin/" + n))
        for n in without:
            with contextlib.suppress(OSError):
                os.remove(self.path("bin/" + n))
        return self.path("bin")

    def start(self, path=None):
        """Seconds until Discord was started."""
        env = {k: v for k, v in os.environ.items() if k not in ("DISPLAY", "WAYLAND_DISPLAY") and not k.startswith(("XDG_", "CINDER"))}
        env.update(PYTHON=sys.executable, PATCHER=PATCHER, T=self.tmp, HOME=self.path("home"),
                   TMPDIR=self.path("tmp"), PATH=path or self.path("bin") + ":" + env["PATH"])
        t0 = time.monotonic()
        subprocess.run(["sh", self.launcher, LINK], env=env, timeout=40, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
        return time.monotonic() - t0

    def read(self, name):
        try:
            with open(self.path(name), encoding="utf-8") as f:
                return f.read()
        except OSError:
            return ""

    def running(self):
        """The stand-ins for curl and wget that still run."""
        out = subprocess.run(["ps", "-eo", "args"], capture_output=True, text=True).stdout
        return [x for x in out.splitlines() if self.path("bin/curl") in x or self.path("bin/wget") in x]

    def log(self):
        return self.read("log").splitlines()

    @property
    def note(self):
        return self.read("data/runtime/check-failed")


@contextlib.contextmanager
def world(secs=SECS):
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("Linux: the shell launcher")
    with tempfile.TemporaryDirectory(prefix="cinder-check-") as t:
        yield World(t, secs)
        # The launcher starts Discord while the check it gave up on is still ending: it must not write in a folder being deleted.
        end = time.monotonic() + 10
        while t in subprocess.run(["ps", "-eo", "args"], capture_output=True, text=True).stdout:
            assert time.monotonic() < end, "something of the launcher still runs"
            time.sleep(0.1)


def in_time(limit, start):
    """start() is one whole run in a world of its own and returns its seconds. A busy machine can make
    a run late; a launcher that really waits too long is late every time."""
    took = []
    while len(took) < 3:
        took.append(start())
        if took[-1] < limit:
            return
    raise AssertionError(f"never under {limit} s: {took}")


def test_a_network_that_never_answers_only_costs_the_deadline():
    def start(how, without):
        with world() as w:
            w.net(how)
            secs = w.start(w.tools(*without))
            assert secs >= SECS - 1, (how, without, secs)
            said = [] if "notify-send" in without else ["notify Getting Discord ready. It opens in a moment."]
            assert w.log() == [*said, "scan", f"discord cinder {LINK}"], (how, without, w.log())
            assert "Discord starts without this check" in w.read("data/launcher.log")
            assert f"no answer within {SECS} s" in w.note
            assert not os.listdir(w.path("tmp"))
            assert not w.running(), (how, without)      # the download has ended with it
            return secs
    for how in (STALL, TRICKLE):
        for without in ((), ("curl",), ("curl", "notify-send"), ("timeout",), ("curl", "timeout")):
            in_time(SECS + 6, lambda: start(how, without))


def test_the_normal_discord_opens_when_the_scan_fails_too():
    def start(without):
        with world() as w:
            w.write("result", "no")
            w.net(STALL)
            secs = w.start(w.tools(*without))
            said, told = ([], []) if without else (["notify Getting Discord ready. It opens in a moment."],
                                                   ["notify Starting Discord without it. Details: "
                                                    + linux.cinder_command({"launcher": w.launcher}) + " --status"])
            assert w.log() == [*said, "scan", *told, f"discord stock {LINK}"]
            return secs
    for without in ((), ("notify-send",)):
        in_time(SECS + 6, lambda: start(without))


def test_a_failure_right_away_waits_for_nothing():
    def start():
        with world() as w:
            w.net(FAIL)
            secs = w.start()
            if secs < SECS:         # (a slower one may well have said that it takes a moment)
                time.sleep(2.5)     # nor does it say so afterwards
                assert w.log() == ["scan", f"discord cinder {LINK}"] and w.note
            return secs
    in_time(SECS, start)


def test_a_saved_pause_still_counts():
    with world() as w:
        w.net(STALL)
        st = os.stat(w.path("phoenix/discord"))
        w.write("data/paused", f"2.0.1\n{st.st_size} {int(st.st_mtime)} {st.st_ino}\n")
        w.start()
        assert w.log()[1:] == [f"discord stock {LINK}"] and w.log()[0].startswith("notify Getting")


def test_an_answer_clears_the_note_and_discords_own_list_has_the_same_deadline():
    limit = 2 * SECS     # the first answer takes 2.5 s, and a busy machine needs time of its own before Discord is asked

    def start():
        with world(limit) as w:
            w.write("manifest", MANIFEST)
            w.write("manifest.sig", sign_release.signature(SEED, MANIFEST.encode(), b"cinder-release-text").decode())
            # the installer's own Phoenix: Discord is asked for a newer build, and doesn't answer
            w.write("phoenix/.cinder-phoenix", "2.0.1\nstable\n")
            w.write("data/install.conf", w.read("data/install.conf") + f"phoenix_owned={w.path('phoenix')}\n")
            os.makedirs(w.path("phoenix/bin"))
            w.write("phoenix/bin/discord-phoenix", "\x7fELF")
            w.write("data/runtime/check-failed", "old\n")
            w.net('case $url in *.sig) cat "$T/manifest.sig" ;; *) sleep 2.5; cat "$T/manifest" ;; esac', STALL)
            secs = w.start()
            assert "discord.com" in w.read("net") and not w.note
            assert secs >= limit - 1
            assert "Discord 2.0.1 is supported by Cinder 1.0.0" in w.read("data/launcher.log")
            assert w.log()[1:] == ["scan", f"discord cinder {LINK}"] and w.log()[0].startswith("notify Getting")
            return secs
    in_time(limit + 2, start)     # one deadline for both, not one each


def test_a_check_by_hand_has_no_deadline():
    with world() as w:
        w.net(FAIL)
        env = {**os.environ, "T": w.tmp, "HOME": w.path("home"), "TMPDIR": w.path("tmp"), "CINDER_DATA_DIR": w.path("data"),
               "PATH": w.path("bin") + ":" + os.environ["PATH"]}
        env.pop("CINDERLAUNCH_CHECKED", None)
        r = subprocess.run(["sh", w.path("data/install.sh"), "--check-update"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert r.returncode == 1 and "without this check" not in r.stderr and "--max-time" not in w.read("net") and not w.note


def test_status_shows_the_note():
    with tempfile.TemporaryDirectory() as t:
        os.makedirs(os.path.join(t, "runtime"))
        linux.save_conf(t, {"phoenix": os.path.join(t, "gone"), "launcher": os.path.join(t, "cinder")})
        note = "2026-12-22 14:00: could not ask whether a Cinder release supports this Discord"
        with open(os.path.join(t, "runtime", "check-failed"), "w") as f:
            f.write(note + "\n")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            linux.status(t)
        assert f"  check      {note}\n" in out.getvalue()


if __name__ == "__main__":
    bad = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except unittest.SkipTest as e:
                print("skip", name, e)
            except Exception as e:
                bad += 1
                print("FAIL", name, type(e).__name__, e)
    sys.exit(1 if bad else 0)
