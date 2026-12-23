"""Two starts of the Linux launcher at once (#335): the real shell script with a stand-in Python (the
scan), installer, Discord and notify-send, in a temp folder. Linux only: the script's stamp is
`stat -L`'s.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_start_lock.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, os, signal, subprocess, sys, tempfile, time, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

LINKS = ["discord://-/channels/1/2", "discord://-/channels/3/4"]
# The scan: notes itself, waits for "go", then does what the file "result" says.
SCAN = """#!/bin/sh
case "$1" in *buildinfo.py) cat >>"$2/launcher.log"; exit 0 ;; esac   # (what cleans and writes the log)
case "$*" in *--scan-only*) ;; *--running*) exit 1 ;; *) exit 0 ;; esac
echo scan >>"$T/log"
[ -e "$T/slow" ] && while [ ! -e "$T/go" ]; do sleep 0.05; done
result="$(cat "$T/result")"
if [ "$result" = moved ]; then   # as linux.py: the launcher is written for the new place, then the scan fails
   [ ! -f "$T/new-launcher" ] || mv "$T/new-launcher" "$CINDER_DATA_DIR/cinder"
   exit 1
fi
case $result in ok | retry) ;; *) exit 1 ;; esac
rt="$CINDER_DATA_DIR/runtime" to=stamp
mkdir -p "$rt"; : >"$rt/libcinder.so"
[ "$result" = ok ] || to=stamp.retry   # a part of the scan failed in itself: the next start tries it again
printf '%s|%s' "$(stat -Lc '%s %Y %i' "$T/discord")" "$(stat -Lc '%s %Y %i' "$T/libcinder.so")" >"$rt/$to"
"""
DISCORD = """#!/bin/sh
how=stock; case "${LD_PRELOAD:-}" in *libcinder.so*) how=cinder ;; esac
unset LD_PRELOAD
( : <&9 ) 2>/dev/null && how="$how+lock"
echo "discord $how $*" >>"$T/log"
"""


class World:
    def __init__(self, tmp, wait):
        self.tmp = tmp
        os.makedirs(self.path("bin")), os.makedirs(self.path("data"), mode=0o700)   # (Cinder wants its folder private)
        for name, text in {"discord": DISCORD, "python": SCAN, "libcinder.so": "",
                           "bin/notify-send": '#!/bin/sh\necho "notify $3" >>"$T/log"\n'}.items():
            self.write(name, text)
        self.write("result", "ok")
        saved, linux.START_WAIT = linux.START_WAIT, wait
        try:
            self.launcher = self.write_launcher("data")
        finally:
            linux.START_WAIT = saved
        self.kids = []

    def path(self, *p):
        return os.path.join(self.tmp, *p)

    def write(self, name, text=""):
        with open(self.path(name), "w") as f:
            f.write(text)
        os.chmod(self.path(name), 0o755)
        return self.path(name)

    def write_launcher(self, data, phoenix="discord", launcher=None):
        return linux.write_launcher({"python": self.path("python"), "cli": "linux.py", "phoenix": self.path(phoenix),
                                     "runtime": self.path("libcinder.so"), "launcher": launcher or self.path(data, "cinder")}, self.path(data))

    def start(self, *args, launcher=None, **env):
        env = {**os.environ, "T": self.tmp, "PATH": self.path("bin") + ":" + os.environ["PATH"], **env}
        p = subprocess.Popen(["sh", launcher or self.launcher, *args], env=env, start_new_session=True,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.kids.append(p)
        return p

    def log(self, word=""):
        try:
            with open(self.path("log")) as f:
                return [x.strip() for x in f if x.startswith(word)]
        except OSError:
            return []

    def until(self, what, secs=10):
        end = time.monotonic() + secs
        while not what():
            assert time.monotonic() < end, self.log()
            time.sleep(0.02)

    def done(self, *ps, secs=15):
        for p in ps:
            out = p.communicate(timeout=secs)[0]
            # (ld.so: the stand-in runtime is an empty file)
            assert not [x for x in out.splitlines() if "ld.so: object" not in x], out


@contextlib.contextmanager
def world(wait=10):
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("Linux: the shell launcher")
    with tempfile.TemporaryDirectory(prefix="cinder-it's-") as t:
        w = World(t, wait)
        try:
            yield w
        finally:
            for p in w.kids:
                with contextlib.suppress(OSError):
                    os.killpg(p.pid, signal.SIGKILL)
                p.communicate()


def two(w, *second):
    """A start in the middle of its scan, and one that waits for it."""
    w.write("slow")
    a = w.start(LINKS[0])
    w.until(lambda: w.log("scan"))
    b = w.start(*second)
    time.sleep(0.5)
    assert w.log() == ["scan"]
    return a, b


def test_the_second_start_uses_what_the_first_made_ready():
    with world() as w:
        a, b = two(w, LINKS[1])
        w.write("go")
        w.done(a, b)
        # each with its link and with Cinder, one scan, and Discord doesn't hold the lock
        assert sorted(w.log()) == sorted(["scan", *(f"discord cinder {x}" for x in LINKS)])


def test_a_failure_is_not_repeated_by_the_starts_that_waited():
    with world() as w:
        w.write("result", "no")
        a, b = two(w, LINKS[1])
        c = w.start()
        time.sleep(0.5)
        w.write("go")
        w.done(a, b, c)
        w.until(lambda: w.log("notify"))
        log = w.log()
        assert log.count("scan") == 1 and len([x for x in log if x.startswith("notify")]) == 1
        assert sorted(w.log("discord")) == sorted(f"discord stock {x}" for x in LINKS)     # c had nothing to open
        w.done(w.start())       # a later start tries again, as before
        assert w.log("scan") == ["scan"] * 2 and w.log("discord")[-1] == "discord stock"
        # and once that works, the old failure is forgotten: a start that waited gets Cinder
        w.write("result", "ok")
        for f in ("go", "log"):
            os.remove(w.path(f))
        w.write("slow")
        a = w.start()
        w.until(lambda: w.log("scan"))
        b = w.start(LINKS[1])
        time.sleep(0.5)
        w.write("go")
        w.done(a, b)
        assert f"discord cinder {LINKS[1]}" in w.log("discord")


def test_a_scan_that_is_tried_again_is_not_tried_again_by_those_that_waited():
    with world() as w:
        w.write("result", "retry")
        a, b = two(w, LINKS[1])
        c = w.start()
        time.sleep(0.5)
        w.write("go")
        w.done(a, b, c)
        assert w.log("scan") == ["scan"]
        assert sorted(w.log("discord")) == sorted(["discord cinder", *(f"discord cinder {x}" for x in LINKS)])
        w.write("result", "ok")
        w.done(w.start())       # the next start does
        assert w.log("scan") == ["scan"] * 2
        w.done(w.start())
        assert w.log("scan") == ["scan"] * 2


def test_discord_was_moved_and_getting_ready_fails():
    """The old script's Discord is gone. The new one's opens, for both, and nobody ends without having opened it."""
    for second in ([LINKS[1]], []):
        with world() as w:
            os.makedirs(w.path("moved"))
            w.write_launcher("data", "moved/discord", w.path("new-launcher"))
            w.write("result", "moved")
            a, b = two(w, *second)
            os.replace(w.path("discord"), w.path("moved", "discord"))
            w.write("go")
            w.done(a, b)
            assert sorted(w.log("discord")) == sorted(f"discord stock {x}" for x in [LINKS[0], *second]), w.log()
            assert len(w.log("scan")) == 2      # the old script's, and one for the new place


def test_a_discord_that_is_gone_for_good_ends_both_without_a_loop():
    with world() as w:
        w.write("result", "no")
        a, b = two(w, LINKS[1])
        os.remove(w.path("discord"))
        w.write("go")
        a.communicate(timeout=15), b.communicate(timeout=15)
        assert a.returncode == b.returncode == 1 and not w.log("discord") and len(w.log("scan")) <= 2


def test_a_start_that_never_gets_done_holds_nobody_up_for_long():
    with world(wait=2) as w:
        a, b = two(w, LINKS[1])
        os.killpg(a.pid, signal.SIGSTOP)
        t0 = time.monotonic()
        w.done(b)
        assert time.monotonic() - t0 < 8
        w.until(lambda: w.log("notify"))        # (sent beside the start, which doesn't wait for it)
        assert sorted(w.log()) == [f"discord stock {LINKS[1]}", "notify Cinder is still getting ready", "scan"]
        assert "another start is still getting Cinder ready" in open(w.path("data", "launcher.log")).read()


def test_the_next_one_takes_over_when_the_first_was_killed():
    with world() as w:
        a, b = two(w, LINKS[1])
        os.killpg(a.pid, signal.SIGKILL)
        w.until(lambda: len(w.log("scan")) == 2)
        w.write("go")
        w.done(b)
        assert w.log("discord") == [f"discord cinder {LINKS[1]}"]


def test_another_installation_does_not_wait():
    with world() as w:
        two(w)
        os.makedirs(w.path("other"), mode=0o700)
        os.remove(w.path("slow"))
        w.done(w.start(launcher=w.write_launcher("other")), secs=5)
        assert w.log("discord") == ["discord cinder"]


def test_the_check_runs_once_and_a_pause_counts_for_both():
    with world() as w:
        w.write("data/install.sh", """( : <&9 ) 2>/dev/null && echo "the check has the lock" >>"$T/log"
echo "check $*" >>"$T/log"
while [ ! -e "$T/go" ]; do sleep 0.05; done
printf '2.0.1\\n%s\\n' "$(stat -Lc '%s %Y %i' "$T/discord")" >"$T/data/paused"
""")
        a = w.start(LINKS[0])
        w.until(lambda: w.log("check"))
        b, c = w.start(LINKS[1]), w.start()
        time.sleep(1.2)
        w.write("go")
        w.done(a, b, c)
        assert w.log("check") == ["check --check-update --gui"] and w.log("scan") == w.log("the check") == []
        assert sorted(w.log("discord")) == sorted(f"discord stock {x}" for x in LINKS)


def test_uninstalled_while_the_second_waited():
    with world() as w:
        a, b = two(w, LINKS[1])
        os.remove(w.launcher)
        w.write("result", "no")
        os.killpg(a.pid, signal.SIGKILL)
        w.done(b)
        assert w.log("discord") == [f"discord stock {LINKS[1]}"]


def test_no_lock_is_no_reason_not_to_start():
    for why in ("no flock", "no locks here", "read-only"):
        with world() as w:
            if why == "no locks here":
                w.write("bin/flock", "#!/bin/sh\nexit 71\n")
            elif why == "read-only":
                os.makedirs(w.path("data", "runtime", "start.lock"))     # can't be opened for writing
            else:
                for d in ("/usr/bin", "/bin"):
                    for n in ("sh", "stat", "cat", "sed", "mkdir", "rm", "find", "sleep", "date", "grep", "id", "mktemp"):
                        if os.path.exists(f"{d}/{n}") and not os.path.lexists(w.path("bin", n)):
                            os.symlink(f"{d}/{n}", w.path("bin", n))
            w.done(w.start(LINKS[0], **({"PATH": w.path("bin")} if why == "no flock" else {})), secs=6)     # no waiting either
            assert w.log() == ["scan", f"discord cinder {LINKS[0]}"], why


def test_nothing_to_get_ready_takes_no_lock():
    with world() as w:
        w.done(w.start())
        os.remove(w.path("data", "runtime", "start.lock"))
        w.done(w.start(LINKS[0]))
        assert w.log() == ["scan", "discord cinder", f"discord cinder {LINKS[0]}"]
        assert not os.path.exists(w.path("data", "runtime", "start.lock"))


def test_a_copy_of_the_runtime_that_was_cut_short_is_made_again():
    with world() as w:
        w.write("libcinder.so", "runtime")
        w.write("python", SCAN.replace(': >"$rt/libcinder.so"', 'cp "$T/libcinder.so" "$rt/libcinder.so"'))
        w.done(w.start())
        w.done(w.start())
        assert w.log("scan") == ["scan"]
        for damaged in ("", "runt"):
            w.write("data/runtime/libcinder.so", damaged)
            w.done(w.start())
            assert open(w.path("data", "runtime", "libcinder.so")).read() == "runtime"
        assert w.log("scan") == ["scan"] * 3 and set(w.log("discord")) == {"discord cinder"}


def ready(w):
    """The scan is done, and there is an installer whose check notes itself (and waits for "go" with "slow")."""
    w.write("data/install.sh", 'echo check >>"$T/log"; [ ! -e "$T/slow" ] || while [ ! -e "$T/go" ]; do sleep 0.05; done\n')
    os.makedirs(w.path("data", "runtime"), exist_ok=True)
    w.write("data/runtime/libcinder.so")
    w.write("data/runtime/stamp", linux.stamp(w.path("discord"), w.path("libcinder.so")))


def test_two_starts_ask_once_about_an_expired_discord():
    with world() as w:
        ready(w)
        w.write("slow")
        w.write("data/runtime/expired", linux.file_stamp(w.path("discord")) + "\noffer\n")
        a = w.start()
        w.until(lambda: w.log("check"))
        b = w.start(LINKS[0])
        time.sleep(1)       # (it waits for the lock)
        w.write("go")
        w.done(a, b)
        assert w.log("check") == ["check"] and len(w.log("discord cinder")) == 2, w.log()


def test_a_discord_that_restarts_itself_is_checked_like_any_start():
    with world() as w:
        ready(w)
        w.write("discord", DISCORD + 'echo "env ${CINDERLAUNCH_CHECKED:-clean}" >>"$T/log"\n')   # (another build now)
        w.done(w.start())
        assert w.log("check") == ["check"] and w.log("env") == ["env clean"], w.log()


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
