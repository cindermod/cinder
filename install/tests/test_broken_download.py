"""Discord's package over a connection that breaks: install.sh goes on where it stopped, or gets all of it again, and never ends
with a file made of parts that don't fit. Runs only the functions that download it, with the real curl, wget and wget2, from an
https server on this computer. Needs openssl.  python3 -m pytest -rs install/tests/test_broken_download.py
"""
import hashlib
import http.server
import os
import random
import re
import select
import shutil
import signal
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("openssl"), reason="needs openssl, on Linux or macOS")
SIZE = 6_000_000
FILE, OTHER = random.Random(1).randbytes(SIZE), random.Random(2).randbytes(SIZE)
SHA = hashlib.sha256(FILE).hexdigest()
PROGRAMS = ["curl", "wget", "wget2"]
PART = f".app.cinder-part-{SHA[:12]}"

# What get_phoenix needs of a run. The package lands in HOME/opt.
RUN = r"""
os=linux action=install home=$HOME dry_run= verbose= yes=1 gui= win= win_on= tty_out= cols_cache=80 g_spin="- +" scan_on= prog_watch= plan_drawn= plan_extra=0 steps=0
c_bold= c_dim= c_reset= c_ember= c_bad= c_ok= c_warn= g_ok=+ g_bad=x g_arrow='>' g_full='#' g_empty=- g_skip=-
work=$HOME/work log=$HOME/work/log state_dir=$HOME/none dir_arg=$HOME/opt/app phx_owned= prev_owned= owned_default=$HOME/opt/app
sha_cmd=sha256sum pick_version=2 pick_channel= discord_closed=
need sha256sum || sha_cmd="shasum -a 256"
mkdir -p "$work"; : >"$log"
FETCH_WAIT=0 FETCH_STALL=2
trap 'cleanup' EXIT
trap 'cleanup 130; exit 130' INT TERM
quit_discord() { :; }
keeps_log() { return 1; }
reopen_discord() { :; }
keep_run_log() { cp "$log" "$HOME/log"; }
install_phoenix() { cp "$1" "$HOME/got"; }
step "Download Discord"; step "Set up"
"""


@pytest.fixture(scope="module")
def cert(tmp_path_factory):
    d = tmp_path_factory.mktemp("cert")
    (d / "c.cnf").write_text("[req]\ndistinguished_name=n\nx509_extensions=e\nprompt=no\n[n]\nCN=localhost\n[e]\n"
                             "subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "c.cnf",
                    "-keyout", "key.pem", "-out", "cert.pem"], cwd=d, check=True, capture_output=True, timeout=60)
    return d


class Server:
    """Serves FILE. plan: for each request in turn how many bytes come before the connection ends (None: all), or a status."""
    def __init__(self, cert):
        self.plan, self.asked, self.ranges, self.files, self.hang, self.redirect, self.date = [], [], True, [FILE], False, False, ""
        me = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if me.redirect and self.path == "/package":
                    self.send_response(302)
                    self.send_header("Location", f"https://localhost:{me.port}/there")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                start = int((re.match(r"bytes=(\d+)-$", self.headers.get("Range") or "") or [0, 0])[1])
                n = len(me.asked)
                me.asked.append(start)
                data = me.files[min(n, len(me.files) - 1)]
                stop = me.plan[n] if n < len(me.plan) else None
                if isinstance(stop, str):
                    self.send_response(int(stop))
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if start and me.ranges:
                    if start >= len(data):
                        self.send_response(416)
                        self.send_header("Content-Range", f"bytes */{len(data)}")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    self.send_response(206)
                    self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
                    data = data[start:]
                else:
                    self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                if me.date:
                    self.send_header("Last-Modified", me.date)
                self.end_headers()
                self.wfile.write(data[:stop])
                self.wfile.flush()
                if stop is not None:
                    if me.hang:
                        time.sleep(8)
                    self.connection.unwrap = None       # no goodbye: the connection is just gone
                    self.close_connection = True

            def log_message(self, *args):
                pass

        class Http(http.server.ThreadingHTTPServer):
            daemon_threads, block_on_close = True, False

            def handle_error(self, *args):
                pass
        self.http = Http(("127.0.0.1", 0), Handler)
        c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        c.load_cert_chain(cert / "cert.pem", cert / "key.pem")
        self.http.socket = c.wrap_socket(self.http.socket, server_side=True, do_handshake_on_connect=False)
        self.port = self.http.server_port
        threading.Thread(target=self.http.serve_forever, daemon=True).start()


@pytest.fixture
def server(cert):
    s = Server(cert)
    yield s
    s.http.shutdown()
    s.http.server_close()


def start(home, cert, server, program="curl", shell=("sh",), sha=SHA, size=SIZE, more="", env=()):
    found = shutil.which(program)
    if not found or not shutil.which(shell[0]):
        pytest.skip(f"no {program}" if not found else f"no {shell[0]}")
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read().rstrip("\n").rsplit("\n", 1)[0]     # (without the call that starts it)
    trust = cert / "cert.pem"
    (home / "bin").mkdir(exist_ok=True)
    if program != "curl":
        (home / "bin" / "wget").write_text(f'#!/bin/sh\nexec "{found}" "$@"\n', newline="\n")
        (home / "bin" / "wget").chmod(0o755)
        more = 'need() { [ "$1" != curl ] && command -v "$1" >/dev/null 2>&1; }\n' + more
    (home / ".curlrc").write_text(f'cacert = "{trust}"\n')
    (home / ".wgetrc").write_text(f"ca_certificate = {trust}\n")
    (home / ".wget2rc").write_text(f"ca-certificate = {trust}\n")
    (home / "run.sh").write_text(text + "\n" + RUN + f"pick_url=https://localhost:{server.port}/package pick_sha={sha} pick_size={size}\n{more}\n"
                                 "get_phoenix 1 2\necho DONE\n", newline="\n")
    given = {"HOME": str(home), "PATH": f"{home}/bin:{os.environ['PATH']}", "LC_ALL": "C", "TERM": "dumb", **dict(env)}
    return subprocess.Popen([*shell, "run.sh"], cwd=home, env=given, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            start_new_session=True, preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))


def run(home, cert, server, **how):
    p = start(home, cert, server, **how)
    out = p.communicate(timeout=120)[0].decode()
    return p.returncode, " ".join(out.split()) + "\n" + (home / "log").read_text()


def opt(home):
    return sorted(os.listdir(home / "opt"))


def good(home, result):
    rc, out = result
    assert rc == 0 and "DONE" in out, out
    assert hashlib.sha256((home / "got").read_bytes()).hexdigest() == SHA, out
    assert opt(home) == [], opt(home)
    return out


@pytest.mark.parametrize("program", PROGRAMS)
def test_it_goes_on_where_it_stopped(tmp_path, cert, server, program):
    server.plan = [1_000_000, 0, 2_000_000]
    out = good(tmp_path, run(tmp_path, cert, server, program=program, more="FETCH_WAIT=1"))
    assert len(server.asked) == 4 and server.asked[0] == 0 and 0 < server.asked[1] == server.asked[2] < server.asked[3], (server.asked, out)
    assert "Trying again in 1 seconds (2 of 5)." in out and re.search(r"The download stopped at \d+(\.\d)? [KM]B\.", out), out


def test_every_shell_can(tmp_path, cert, server):
    """Alpine's: it isn't supported, but the functions work there too."""
    server.plan = [1_000_000]
    good(tmp_path, run(tmp_path, cert, server, shell=("busybox", "sh")))
    assert server.asked[1] > 0


@pytest.mark.parametrize("program", PROGRAMS)
def test_after_a_redirect_too(tmp_path, cert, server, program):
    server.plan, server.redirect = [1_000_000], True
    good(tmp_path, run(tmp_path, cert, server, program=program))
    assert len(server.asked) == 2 and server.asked[1] > 0


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_server_that_cannot_go_on(tmp_path, cert, server, program):
    server.plan, server.ranges = [1_000_000, None, 2_000_000], False
    out = good(tmp_path, run(tmp_path, cert, server, program=program))
    assert len(server.asked) <= 4, (server.asked, out)


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_file_that_changed_meanwhile(tmp_path, cert, server, program):
    """The first part is of another file: its end fits, the whole doesn't."""
    server.plan, server.files = [2_000_000], [OTHER, FILE]
    out = good(tmp_path, run(tmp_path, cert, server, program=program))
    assert "the parts of it are not one file" in out and server.asked[1] > 0 and server.asked[2:] == [0], (server.asked, out)


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_file_that_is_shorter_now(tmp_path, cert, server, program):
    server.plan, server.files = [2_000_000], [FILE, OTHER[:900_000], FILE]
    good(tmp_path, run(tmp_path, cert, server, program=program))
    assert server.asked[-1] == 0


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_connection_that_hangs(tmp_path, cert, server, program):
    server.plan, server.hang = [1_000_000], True
    good(tmp_path, run(tmp_path, cert, server, program=program))
    assert server.asked[1] > 0


def test_the_count_starts_again_when_it_gets_further(tmp_path, cert, server):
    server.plan = [1_100_000] * 5
    good(tmp_path, run(tmp_path, cert, server, more="FETCH_TRIES=2"))
    assert len(server.asked) == 6


@pytest.mark.parametrize("program", PROGRAMS)
def test_it_gives_up_and_the_next_run_goes_on(tmp_path, cert, server, program):
    server.plan = [2_000_000, 0, 0, 0, 0, 0]
    rc, out = run(tmp_path, cert, server, program=program)
    assert rc == 1 and not (tmp_path / "got").exists() and len(server.asked) == 5, (server.asked, out)
    assert "Download Discord failed: it stopped 5 times in a row. Check your internet connection, then run this again." in out, out
    assert opt(tmp_path) == [PART] and out.count("The next run goes on from ") == 1 and f"that part waits in ~/opt/{PART}." in out, out
    half = (tmp_path / "opt" / PART).read_bytes()
    assert half and half == FILE[:len(half)]
    server.plan, server.asked = [], []
    good(tmp_path, run(tmp_path, cert, server, program=program))
    assert server.asked == [len(half)]


def test_a_part_that_waited_and_is_damaged(tmp_path, cert, server):
    (tmp_path / "opt").mkdir()
    (tmp_path / "opt" / PART).write_bytes(bytes(3_000_000))
    good(tmp_path, run(tmp_path, cert, server))
    assert server.asked == [3_000_000, 0]


@pytest.mark.parametrize("size", [SIZE, 0])
@pytest.mark.parametrize("program", PROGRAMS)
def test_a_whole_package_that_waited(tmp_path, cert, server, program, size):
    """Asked for what comes after its end, the server would say 416."""
    (tmp_path / "opt").mkdir()
    (tmp_path / "opt" / PART).write_bytes(FILE)
    good(tmp_path, run(tmp_path, cert, server, program=program, size=size))
    assert server.asked == []


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_package_that_waited_and_is_too_long(tmp_path, cert, server, program):
    (tmp_path / "opt").mkdir()
    (tmp_path / "opt" / PART).write_bytes(FILE + b"x")
    good(tmp_path, run(tmp_path, cert, server, program=program, size=0))
    assert server.asked == [SIZE + 1, 0]


@pytest.mark.parametrize("stub", ['install_phoenix() { echo "could not be unpacked"; return 1; }', 'install_phoenix() { kill -INT $$; sleep 5; }'])
def test_an_unpack_that_fails_or_is_stopped_keeps_the_package(tmp_path, cert, server, stub):
    rc, out = run(tmp_path, cert, server, more=stub)
    assert rc and opt(tmp_path) == [PART] and (tmp_path / "opt" / PART).read_bytes() == FILE, (rc, out)
    assert out.count(f"The next run doesn't download Discord's app again: it waits in ~/opt/{PART}.") == 1, out
    good(tmp_path, run(tmp_path, cert, server))
    assert server.asked == [0]


def test_a_package_made_long_ago_is_not_an_old_part(tmp_path, cert, server):
    """wget gives a file the server's date, and curl does with remote-time."""
    server.date = "Mon, 01 Jan 2024 00:00:00 GMT"
    late = 'printf "remote-time\\n" >>"$HOME/.curlrc"\n'
    rc, out = run(tmp_path, cert, server, more=late + "install_phoenix() { return 1; }")
    assert rc == 1 and opt(tmp_path) == [PART] and (tmp_path / "opt" / PART).stat().st_mtime > time.time() - 3600, out


@pytest.mark.parametrize("stop", ["", 'sha256() { kill -TERM $$; sleep 5; }\n'])
@pytest.mark.parametrize("program", PROGRAMS)
def test_a_package_made_long_ago_stays_when_its_check_is_stopped(tmp_path, cert, server, program, stop):
    """Also the part of it that waited for 13 days is new again once a run has looked at it."""
    server.date = "Mon, 01 Jan 2024 00:00:00 GMT"
    if not stop:
        (tmp_path / "opt").mkdir()
        (tmp_path / "opt" / PART).write_bytes(FILE)
        then = time.time() - 13 * 86400
        os.utime(tmp_path / "opt" / PART, (then, then))
    rc, out = run(tmp_path, cert, server, program=program, more='printf "remote-time\\n" >>"$HOME/.curlrc"\n' + (stop or "install_phoenix() { return 1; }"))
    assert rc and opt(tmp_path) == [PART] and (tmp_path / "opt" / PART).stat().st_mtime > time.time() - 3600, (rc, out)


@pytest.mark.skipif(sys.platform != "linux", reason="/proc")
@pytest.mark.parametrize("shell", [("sh",), ("bash",), ("busybox", "sh")], ids=" ".join)
def test_two_runs_at_once(tmp_path, cert, server, shell):
    """The second one leaves the file to the first, which goes on with it."""
    server.plan, server.hang = [1_000_000], True
    first = start(tmp_path, cert, server, more="FETCH_STALL=6")
    part, end = tmp_path / "opt" / PART, time.monotonic() + 30
    while not (part.exists() and part.stat().st_size):
        assert time.monotonic() < end and first.poll() is None
        time.sleep(0.05)
    asked = len(server.asked)
    second = tmp_path / "second"
    second.mkdir()
    rc, out = run(second, cert, server, shell=shell, more='dir_arg="$HOME/../opt/app"')
    assert rc == 1 and f"{PART} open. That is probably another run of this installer" in out and "next run" not in out, out
    assert part.exists() and len(server.asked) == asked, (server.asked, out)
    out = first.communicate(timeout=60)[0].decode()
    assert first.returncode == 0 and (tmp_path / "got").read_bytes() == FILE and opt(tmp_path) == [], out


@pytest.mark.parametrize("shell", ["sh", "bash"])
def test_a_full_disk_keeps_what_there_is(tmp_path, cert, server, shell):
    """Its files can be 2 MB at most here, or 4 MB: one of ulimit's blocks has 512 bytes in sh and 1024 in bash, also where that is sh (macOS)."""
    if subprocess.run(["sh", "-c", "trap '' XFSZ; ulimit -f 4096"], capture_output=True).returncode:
        pytest.skip("no ulimit -f")
    rc, out = run(tmp_path, cert, server, shell=(shell,), more="trap '' XFSZ; ulimit -f 4096")
    assert rc == 1 and opt(tmp_path) == [PART], out
    kept = (tmp_path / "opt" / PART).stat().st_size
    said = {4096 * 512: "2.1 MB", 4096 * 1024: "4.2 MB"}
    assert kept in said and f"The next run goes on from {said[kept]}" in out, (kept, out)
    server.asked = []
    good(tmp_path, run(tmp_path, cert, server))
    assert server.asked == [kept]


def test_a_part_of_another_package_goes_and_so_does_an_old_one(tmp_path, cert, server):
    """Its place is needed for this one. In a run that downloads nothing it stays for two weeks."""
    (tmp_path / "opt").mkdir()
    other, days = tmp_path / "opt" / ".app.cinder-part-0123456789ab", 86400
    for age, stays in ((0, True), (13 * days, True), (15 * days, False)):
        other.write_text("x")
        os.utime(other, (time.time() - age, time.time() - age))
        rc, out = run(tmp_path, cert, server, more="phoenix_leftovers; exit 0")
        assert rc == 0 and other.exists() == stays, (age, out)
    other.write_text("x")
    good(tmp_path, run(tmp_path, cert, server))


def test_a_package_next_to_a_folder_of_its_own_is_found_again(tmp_path, cert, server):
    """--dir: an uninstall, and an install to the usual folder, know of it from install.conf."""
    usual = "state_dir=$HOME/data conf=$HOME/data/install.conf owned_default=$HOME/usual/app\n"
    fails = usual + "install_phoenix() { return 1; }"
    again = usual + "dir_arg= prev_part=; conf_get part_of prev_part\n"
    save = again + "phx= release_build=9 mode=alongside unpause() { :; }\ndiscord_build_now() { :; }\nsaved_base() { :; }\nput_whole() { cat >\"$1\"; }\n"
    save = save.replace("mode=alongside unpause", "mode=alongside\nunpause")
    for then in (again + "action=uninstall; phoenix_leftovers; exit 0", save + ': >"$work/install.sh.new"; save_record; exit 0'):
        server.asked = []
        rc, out = run(tmp_path, cert, server, more=fails)
        assert rc == 1 and "The next run with the same --dir doesn't download Discord's app again" in out, out
        assert opt(tmp_path) == [PART] and (tmp_path / "data" / "install.conf").read_text() == f"part_of={tmp_path}/opt/app\n"
        assert (tmp_path / "data" / ".cinder-folder").exists()
        rc, out = run(tmp_path, cert, server, more=then)
        assert rc == 0 and opt(tmp_path) == [], out
    assert "part_of" not in (tmp_path / "data" / "install.conf").read_text()
    # one folder is on record: what waits next to another one goes when that changes, and so does what waits in the usual place
    assert run(tmp_path, cert, server, more=fails)[0] == 1
    usual_part = tmp_path / "usual" / ".app.cinder-part-0123456789ab"
    usual_part.parent.mkdir()
    usual_part.write_text("x")
    elsewhere = again + 'dir_arg="$HOME/else where/app"\n'
    assert run(tmp_path, cert, server, more=elsewhere + "install_phoenix() { return 1; }")[0] == 1
    assert opt(tmp_path) == [] and os.listdir(tmp_path / "else where") == [PART] and usual_part.exists()
    rc, out = run(tmp_path, cert, server, more=elsewhere)
    assert rc == 0 and os.listdir(tmp_path / "else where") == [] and not usual_part.exists(), out
    assert "part_of" not in (tmp_path / "data" / "install.conf").read_text()
    # an uninstall of an app in a folder of its own finds the one in the usual place too
    usual_part.write_text("x")
    rc, out = run(tmp_path, cert, server, more=again + "prev_owned=$HOME/opt/app action=uninstall; phoenix_leftovers; exit 0")
    assert rc == 0 and not usual_part.exists(), out
    # nor does the record stay once the app is in
    good(tmp_path, run(tmp_path, cert, server, more=usual))
    assert "part_of" not in (tmp_path / "data" / "install.conf").read_text()


def test_the_room_a_part_takes_is_not_asked_for_again(tmp_path, cert, server):
    """df says 2 MB less than the package and the app need together."""
    room = f"pick_size={SIZE} pick_sha={SHA} df() {{ printf 'x\\nx x x {SIZE * 4 // 1024 - 2000} x x\\n'; }}".replace(" df", "\ndf") + "\nphoenix_room; exit 0"
    rc, out = run(tmp_path, cert, server, more=room)
    assert rc == 1 and "not enough free space" in out, out
    (tmp_path / "opt").mkdir()
    (tmp_path / "opt" / PART).write_bytes(bytes(3_000_000))
    rc, out = run(tmp_path, cert, server, more=room)
    assert rc == 0, out


def test_a_part_that_is_a_link_is_left_alone(tmp_path, cert, server):
    (tmp_path / "opt").mkdir()
    (tmp_path / "mine").write_text("mine")
    (tmp_path / "opt" / PART).symlink_to(tmp_path / "mine")
    rc, out = run(tmp_path, cert, server)
    assert rc == 0 and server.asked == [0] and (tmp_path / "mine").read_text() == "mine", out


def test_the_end_of_an_install_and_an_uninstall_remove_old_parts(tmp_path, cert, server):
    for then in ("remove_parts \"$(phoenix_home)\"", "action=uninstall; phoenix_leftovers"):
        (tmp_path / "opt").mkdir(exist_ok=True)
        for name in (".app.cinder-part-0123456789ab", ".other.cinder-part-0123456789ab"):
            (tmp_path / "opt" / name).write_text("x")
        rc, out = run(tmp_path, cert, server, more=then + "; exit 0")
        assert rc == 0 and opt(tmp_path) == [".other.cinder-part-0123456789ab"], (then, out)


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_package_that_is_not_there_is_not_asked_for_again(tmp_path, cert, server, program):
    server.plan = ["404"] * 9
    rc, out = run(tmp_path, cert, server, program=program)
    assert rc == 1 and "Download Discord failed" in out and "Trying again" not in out, out
    assert len(server.asked) == 1 and opt(tmp_path) == []


def test_a_busy_server_is_asked_again(tmp_path, cert, server):
    server.plan = ["503", "429"]
    out = good(tmp_path, run(tmp_path, cert, server, more="FETCH_WAIT=1"))
    assert "The download didn't start. Trying again in 2 seconds (3 of 5)." in out, out


def test_a_whole_file_that_is_wrong(tmp_path, cert, server):
    server.files = [OTHER]
    rc, out = run(tmp_path, cert, server)
    assert rc == 1 and "sha256: got" in out and server.asked == [0] and opt(tmp_path) == [], out


def test_the_size_can_be_unknown(tmp_path, cert, server):
    server.plan = [1_000_000]
    good(tmp_path, run(tmp_path, cert, server, size=0))


@pytest.mark.parametrize("sig,code", [(signal.SIGINT, 130), (signal.SIGTERM, 130), (signal.SIGKILL, -9)])
def test_stopped_by_hand_it_goes_on_the_next_time(tmp_path, cert, server, sig, code):
    """In the middle of a pause. (SIGINT goes to all programs of a terminal, as Ctrl+C sends it.) SIGKILL can't be noticed."""
    server.plan = [1_000_000] + [0] * 20
    p = start(tmp_path, cert, server, more="FETCH_WAIT=30")
    end = time.monotonic() + 30
    while not (tmp_path / "work" / "again").exists():
        assert time.monotonic() < end and p.poll() is None
        time.sleep(0.05)
    p.send_signal(sig) if sig == signal.SIGTERM else os.killpg(p.pid, sig)
    out = p.communicate(timeout=20)[0].decode()
    assert p.returncode == code and opt(tmp_path) == [PART], out
    if sig != signal.SIGKILL:
        assert not (tmp_path / "work").exists() and out.count("The next run goes on from ") == 1, out
    had = (tmp_path / "opt" / PART).stat().st_size
    server.plan, server.asked = [], []
    good(tmp_path, run(tmp_path, cert, server))
    assert server.asked == [had] and had > 0


def test_stopped_before_anything_came_leaves_nothing(tmp_path, cert, server):
    server.plan = [0] * 20
    p = start(tmp_path, cert, server, more="FETCH_WAIT=30")
    end = time.monotonic() + 30
    while not (tmp_path / "work" / "again").exists():
        assert time.monotonic() < end and p.poll() is None
        time.sleep(0.05)
    p.terminate()
    out = p.communicate(timeout=20)[0].decode()
    assert opt(tmp_path) == [] and "next run" not in out, out


@pytest.mark.skipif(sys.platform != "linux", reason="a terminal as Linux has it")
def test_on_a_terminal(tmp_path, cert, server):
    """The bar goes on from what is there, never back, and the pause is said in its line."""
    server.plan = [3_000_000, 1_000_000]
    rc, out = run(tmp_path, cert, server, more="FETCH_WAIT=1 plan_drawn=1 tty_out=1 progress_bar() { echo \"BAR $1 $2 $3\"; }".replace(" progress", "\nprogress"))
    good(tmp_path, (rc, out))
    bars = [tuple(map(int, b)) for b in re.findall(r"BAR (-?\d+) (\d+) (-?\d+)", out)]
    assert bars and all(speed >= 0 and size == SIZE for _, size, speed in bars) and [b[0] for b in bars] == sorted(b[0] for b in bars), bars
    assert "Trying again in 1 seconds (2 of 5)." in out, out


class Proxy(socketserver.BaseRequestHandler):
    """An http proxy for https (CONNECT) that ends its first connection after 2 MB."""
    seen: list = []

    def handle(self):
        head = b""
        while b"\r\n\r\n" not in head:
            head += self.request.recv(4096)
        host, _, port = head.split()[1].decode().partition(":")
        self.seen.append(head.split(b"\r\n")[0])
        left = 2_000_000 if len(self.seen) == 1 else 1 << 40
        with socket.create_connection((host, int(port))) as far:
            self.request.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
            while left > 0:
                for s in select.select([far, self.request], [], [], 20)[0]:
                    data = s.recv(65536)
                    if not data:
                        return
                    (self.request if s is far else far).sendall(data)
                    left -= len(data)


@pytest.mark.parametrize("program", PROGRAMS)
def test_through_a_proxy(tmp_path, cert, server, program):
    Proxy.seen = []
    socketserver.ThreadingTCPServer.daemon_threads = True
    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Proxy) as proxy:
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            good(tmp_path, run(tmp_path, cert, server, program=program, env={"https_proxy": f"http://127.0.0.1:{proxy.server_address[1]}"}))
        finally:
            proxy.shutdown()
    assert len(Proxy.seen) == 2 and Proxy.seen[0].startswith(b"CONNECT localhost:") and server.asked[1] > 0, (Proxy.seen, server.asked)
