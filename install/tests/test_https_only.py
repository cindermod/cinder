"""The installers only follow https redirects: install.ps1 in Windows PowerShell 5.1 and PowerShell 7
(test_https_only.ps1), and install.sh's wget steps with a stand-in wget. Downloads only, from servers on
this computer; nothing is installed.  python -m pytest install/tests/test_https_only.py
"""
import http.server
import os
import re
import shutil
import subprocess
import sys
import threading

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
# What a server may say and nobody should share: none of it may be in the log.
HEADERS = [("Set-Cookie", "session=SECRET; Path=/"), ("X-Made-Up", "SECRET"), ("Server", "SECRET/1.0")]
MOST_REQUESTS = 200     # (a client that goes in circles gets an error then)


@pytest.fixture
def servers():
    """(address on 127.0.0.1, address on 127.0.0.2, what the second one was asked). A Mac has only the first of them:
    there the second server is another port of it."""
    asked, count, made = [], [0], []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            port, path = self.server.server_port, self.path.split("?")[0]
            count[0] += 1
            if self.server is made[1]:
                asked.append(path)
            to = {"/hop": f"http://user:SECRET@localhost:{port}/hop2?key=SECRET#SECRET", "/hop2": "/text", "/circle": "/circle", "/file": "file:///C:/SECRET",
                  "/away": f"{other}/text?key=SECRET", "/through": f"{other}/back", "/back": f"{base}/text"}.get(path)
            if count[0] > MOST_REQUESTS or not to and path != "/text":
                self.send_response(500)
                body = b""
            elif to:
                self.send_response(302)
                self.send_header("Location", to)
                body = b""
            else:
                self.send_response(200)
                body = "caf\u00e9".encode()
            for h in HEADERS:
                self.send_header(*h)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command == "GET":
                self.wfile.write(body)
        do_HEAD = do_GET

        def log_message(self, *args):
            pass
    for host in ("127.0.0.1", "127.0.0.1" if sys.platform == "darwin" else "127.0.0.2"):
        s = http.server.ThreadingHTTPServer((host, 0), Handler)
        made.append(s)
        threading.Thread(target=s.serve_forever, daemon=True).start()
    base, other = (f"http://{s.server_address[0]}:{s.server_port}" for s in made)
    yield base, other, asked
    for s in made:
        s.shutdown()
        s.server_close()


@pytest.mark.skipif(sys.platform != "win32", reason="install.ps1 is Windows'")
@pytest.mark.parametrize("shell", ["powershell.exe", "pwsh.exe"])
def test_install_ps1(servers, shell):
    if not shutil.which(shell):
        pytest.skip(f"no {shell}")
    base, other, asked = servers
    try:
        r = subprocess.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", os.path.join(HERE, "test_https_only.ps1"),
                            "-Base", base, "-Other", other], capture_output=True, text=True, timeout=300)   # (100 s on GitHub)
    except OSError as e:        # the Store's alias for PowerShell 7 doesn't start everywhere
        pytest.skip(f"{shell} doesn't start here: {e}")
    assert r.returncode == 0 and "FAIL" not in r.stdout and r.stdout.count("PASS") == 23, r.stdout + r.stderr
    assert asked == []      # refused before anything was asked there


WGET = r"""#!/bin/sh
# a stand-in: https addresses only, says where a redirect goes as wget -S does, and exits 8 for one
[ "$1" = --version ] && { echo "GNU Wget 1.21.4 built on linux-gnu."; exit 0; }
echo "$*" >>"$T/calls"
while [ $# -gt 1 ]; do case $1 in -O) out=$2 ;; esac; shift; done
more() { printf '  Set-Cookie: session=SECRET; Path=/\r\n  X-Made-Up: HTTP/1.1 SECRET\r\n  Server: SECRET\r\n' >&2; }
say() { printf '  HTTP/1.1 302 SECRET\r\n  %s\r\n' "$1" >&2; more; : >"$out"; exit 8; }
text() { printf '  HTTP/1.1 200 OK\r\n' >&2; more; echo text >"$out"; }
case $1 in
   https://a/full) say "Location: https://b/deep/text" ;;
   https://b/deep/text | https://a/text | https://c/text | "https://user:SECRET@d:44/text?key=SECRET") text ;;
   https://a/host) say "location: //c/text" ;;
   https://a/path) say "LOCATION: /text" ;;
   https://a/away) say "Location: http://user:SECRET@b/text?key=SECRET" ;;
   https://a/query) say "Location: https://user:SECRET@d:44/text?key=SECRET" ;;
   https://a/relative) say "Location: text" ;;
   https://a/circle) say "Location: https://a/circle" ;;
   https://a/down) exit 4 ;;
   https://a/empty) : >"$out" ;;
   *) echo "asked for $1" >>"$T/wrong"; exit 1 ;;
esac
"""
# wget2: goes to the end itself, and one it doesn't follow is no error: exit 0, nothing written and nothing said
WGET2 = r"""#!/bin/sh
[ "$1" = --version ] && { echo "GNU Wget2 2.1.0 - multithreaded metalink/file/website downloader"; exit 0; }
echo "$*" >>"$T/calls"
case " $* " in *" --https-only --secure-protocol=TLSv1_2 --max-redirect=10 "*) ;; *) echo "asked for $*" >>"$T/wrong" ;; esac
while [ $# -gt 1 ]; do case $1 in -O) out=$2 ;; esac; shift; done
case $1 in
   https://a/full | https://a/host | https://a/path | https://a/text | https://a/relative | https://a/query) echo text >"$out" ;;
   https://a/away | https://a/circle | https://a/empty) ;;
   https://a/down) exit 4 ;;
   *) echo "asked for $1" >>"$T/wrong"; exit 1 ;;
esac
"""
# Debian 12's, which only takes GnuTLS' own words
WGET2_OLD = WGET2.replace("Wget2 2.1.0", "Wget2 1.99.1").replace("=TLSv1_2 ", "=NORMAL:-VERS-SSL3.0:-VERS-TLS1.0:-VERS-TLS1.1 ")
STEPS = {WGET: ["full 0 text 2", "host 0 text 2", "path 0 text 2", "text 0 text 1", "away 1 1", "relative 1 1", "circle 1 10",
                "down 4 1", "empty 1 1", "query 0 text 2"],
         WGET2: ["full 0 text 1", "host 0 text 1", "path 0 text 1", "text 0 text 1", "away 1 1", "relative 0 text 1", "circle 1 1",
                 "down 4 1", "empty 1 1", "query 0 text 1"]}
STEPS[WGET2_OLD] = STEPS[WGET2]


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh")
@pytest.mark.parametrize("deadline", ["", "net_by=$(($(date +%s) + 60)); "])
@pytest.mark.parametrize("program", [WGET, WGET2, WGET2_OLD], ids=["wget", "wget2", "wget2 1.99.1"])
def test_install_sh_with_wget(tmp_path, deadline, program):
    with open(os.path.join(HERE, "..", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    functions = "\n".join(re.search(rf"^{n}\(\) {{.*?^}}", text, re.M | re.S).group(0) for n in ("fetch", "wget_https", "wget_tls", "by_deadline", "limited"))
    functions += "\n" + re.search(r"^web_site\(\) .*$", text, re.M).group(0)
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "wget").write_text(program, newline="\n")
    os.chmod(tmp_path / "bin" / "wget", 0o755)
    script = tmp_path / "run.sh"
    script.write_text(functions + r"""
T=$(pwd); export T; PATH=$T/bin:$PATH; work=$T log=$T/log dry_run= step_pid=; : >"$log"
need() { [ "$1" = wget ]; }
local_ok() { return 1; }
vlog() { echo "$*" >>"$log"; }
""" + deadline + r"""
for p in full host path text away relative circle down empty query; do
   echo old >got; : >calls
   if fetch "https://a/$p" got; then rc=0; else rc=$?; fi
   echo "$p $rc $(cat got 2>/dev/null) $(grep -c . calls)"
done
fetch http://a/text got || echo "http refused"
[ -e wrong ] && cat wrong
cat log
""", newline="\n")
    r = subprocess.run(["sh", "run.sh"], cwd=tmp_path, capture_output=True, text=True, timeout=120)
    out = [" ".join(ln.split()) for ln in r.stdout.splitlines()]
    assert out[:11] == [*STEPS[program], "http refused"], r.stdout + r.stderr
    if program == WGET:
        assert "redirected to http://b (not https)" in out and "too many redirects" in out
        assert "redirected to https://d:44" in out and "redirected to another address (not https)" in out
        assert "HTTP/1.1 302" in out and "HTTP/1.1 200" in out and "wget ended with 4" in out
    assert "nothing came: an empty file, too many redirects or one that isn't https" in out
    assert not any("asked for" in ln for ln in out)
    assert "SECRET" not in r.stdout + r.stderr and "Cookie" not in r.stdout, r.stdout + r.stderr


@pytest.mark.skipif(not shutil.which("sh") or not shutil.which("curl"), reason="no sh or no curl")
@pytest.mark.parametrize("deadline", ["", "net_by=$(($(date +%s) + 60)); "])
def test_no_header_in_the_log_with_curl(servers, tmp_path, deadline):
    """The real curl. A script in its place turns https into http, for the server of this test."""
    with open(os.path.join(HERE, "..", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    functions = "\n".join(re.search(rf"^{n}\(\) {{.*?^}}", text, re.M | re.S).group(0) for n in ("fetch", "by_deadline", "limited"))
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "curl").write_text(f"""#!/bin/sh
for x; do shift; case $x in =https) x='=http' ;; https://*) x=http://${{x#https://}} ;; esac; set -- "$@" "$x"; done
exec "{shutil.which("curl").replace(os.sep, "/")}" --noproxy '*' "$@"
""", newline="\n")
    os.chmod(tmp_path / "bin" / "curl", 0o755)
    base = servers[0].replace("http://", "https://")
    (tmp_path / "run.sh").write_text(functions + r"""
T=$(pwd); PATH=$T/bin:$PATH; work=$T log=$T/log dry_run= step_pid=; : >"$log"
need() { [ "$1" = curl ]; }
local_ok() { return 1; }
vlog() { echo "$*" >>"$log"; }
""" + deadline + f"""
for p in text hop file missing; do
   if fetch "{base}/$p" got 2>>"$log"; then echo "$p came"; else echo "$p failed"; fi
done
cat log
""", newline="\n")
    r = subprocess.run(["sh", "run.sh"], cwd=tmp_path, capture_output=True, text=True, timeout=120)
    out = r.stdout.splitlines()
    assert out[:4] == ["text came", "hop came", "file failed", "missing failed"], r.stdout + r.stderr
    assert "error: 500" in r.stdout and "SECRET" not in r.stdout + r.stderr and "Cookie" not in r.stdout, r.stdout + r.stderr


def test_curl_only_follows_https_too():
    """Every curl in the shell installers has both limits."""
    for name in (os.path.join(HERE, "..", "install.sh"), os.path.join(HERE, "..", "..", "install-linux.sh")):
        with open(name, encoding="utf-8") as f:
            for i, line in enumerate(f, 1):
                if re.search(r"^[^#]*\bcurl -", line):
                    assert "--proto '=https' --proto-redir '=https' --tlsv1.2" in line, f"{name}:{i}"
                if re.search(r"^[^#]*\bwget -(?!-version)", line):
                    assert re.search(r'--https-only --secure-protocol=(TLSv1_2 --max-redirect=0|"\$wh_tls" \$wh_steps) ', line), f"{name}:{i}"


OLD_WGET = r'''#!/bin/sh
for x; do case $x in $REFUSES) echo "wget: unrecognized option: $x" >&2; exit 2 ;; --version) echo "GNU Wget"; exit 0 ;; esac; done
echo "a download: $*"; exit 0
'''


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh")
@pytest.mark.parametrize("action,refuses,want", [
    ("install", "none", "goes on"), ("install", "--secure-protocol=*", "TLS 1.2 or newer"),
    ("check", "--https-only", "TLS 1.2 or newer"), ("uninstall", "--secure-protocol=*", "goes on")])
def test_a_wget_without_the_options_stops_with_a_message(tmp_path, action, refuses, want):
    with open(os.path.join(HERE, "..", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    check = re.search(r"^   if ! need curl; then\n.*?^   fi\n", text, re.M | re.S).group(0)
    fits = re.search(r"^wget_fits\(\) .*$", text, re.M).group(0)
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "wget").write_text(OLD_WGET.replace("$REFUSES", refuses), newline="\n")
    os.chmod(tmp_path / "bin" / "wget", 0o755)
    (tmp_path / "run.sh").write_text(f'''{fits}
PATH=$(pwd)/bin:$PATH action={action}
need() {{ [ "$1" = wget ]; }}
die() {{ echo "stopped: $*"; exit 1; }}
{check}echo "goes on"
''', newline="\n")
    r = subprocess.run(["sh", "run.sh"], cwd=tmp_path, capture_output=True, text=True, timeout=60)
    assert want in r.stdout and "a download" not in r.stdout, r.stdout + r.stderr
    assert (r.returncode == 0) == (want == "goes on")
