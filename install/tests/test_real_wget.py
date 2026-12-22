"""install.sh's download functions with the real wget and wget2 (test_https_only.py has a stand-in): https servers
on this computer, with a certificate made for the run. Downloads only; nothing is installed.
Needs openssl and one of the two.  python3 -m pytest -rs install/tests/test_real_wget.py
"""
import http.server
import os
import re
import shutil
import ssl
import subprocess
import threading
import time

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
MOST_REQUESTS = 200     # (a client that goes in circles gets an error then)
PROGRAMS = ["wget", "wget2"]
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("openssl"), reason="needs openssl, on Linux or macOS")


@pytest.fixture(scope="module")
def cert(tmp_path_factory):
    d = tmp_path_factory.mktemp("cert")
    (d / "c.cnf").write_text("[req]\ndistinguished_name=n\nx509_extensions=e\nprompt=no\n[n]\nCN=localhost\n[e]\n"
                             "subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "c.cnf",
                    "-keyout", "key.pem", "-out", "cert.pem"], cwd=d, check=True, capture_output=True, timeout=60)
    return d


@pytest.fixture
def servers(cert):
    """(https address, a second one, what the plain http server was asked)"""
    asked, count, made = [], [0], []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            count[0] += 1
            path, body = self.path, b""
            if self.server is made[2]:
                asked.append(path)
            to = {"/full": f"{second}/deep/text", "/host": second[6:] + "/text", "/path": "/text", "/away": f"{plain}/text",
                  "/relative": "text", "/circle": "/circle"}.get(path)
            if path == "/stall":
                time.sleep(12)
            if count[0] > MOST_REQUESTS:
                self.send_response(500)
            elif to:
                self.send_response(302)
                self.send_header("Location", to)
            elif path in ("/text", "/deep/text"):
                body = b"text\n"
                self.send_response(200)
            else:
                self.send_response(404)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    class Server(http.server.ThreadingHTTPServer):
        daemon_threads, block_on_close = True, False

        def handle_error(self, *args):      # a client that was ended in the middle
            pass
    for tls in (True, True, False):
        s = Server(("127.0.0.1", 0), Handler)
        if tls:
            c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            c.load_cert_chain(cert / "cert.pem", cert / "key.pem")
            s.socket = c.wrap_socket(s.socket, server_side=True)
        made.append(s)
    first, second = (f"https://localhost:{s.server_port}" for s in made[:2])
    plain = f"http://localhost:{made[2].server_port}"
    for s in made:
        threading.Thread(target=s.serve_forever, daemon=True).start()
    yield first, second, asked
    for s in made:
        s.shutdown()
        s.server_close()


def run(tmp_path, program, trust, body):
    found = shutil.which(program)
    if not found:
        pytest.skip(f"no {program}")
    with open(os.path.join(HERE, "..", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    functions = "\n".join(re.search(rf"^{n}\(\) {{.*?^}}", text, re.M | re.S).group(0) for n in ("fetch", "wget_https", "by_deadline"))
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "wget").write_text(f'#!/bin/sh\nexec "{found}" "$@"\n', newline="\n")
    os.chmod(tmp_path / "bin" / "wget", 0o755)
    if trust:       # the two programs' own settings files
        (tmp_path / ".wgetrc").write_text(f"ca_certificate = {trust}\n")
        (tmp_path / ".wget2rc").write_text(f"ca-certificate = {trust}\n")
    (tmp_path / "run.sh").write_text(functions + r"""
T=$(pwd); PATH=$T/bin:$PATH; work=$T log=$T/log dry_run= step_pid= net_by=; wget --version | head -n 1 >"$log"
need() { [ "$1" = wget ]; }
local_ok() { return 1; }
vlog() { echo "$*" >>"$log"; }
get() { rm -f got; if fetch "$1" got; then rc=0; else rc=failed; fi; echo "$2 $rc $(cat got 2>/dev/null)"; }
""" + body + "\ncat log\n", newline="\n")
    env = {k: v for k, v in os.environ.items() if k not in ("WGETRC", "WGET2RC", "SSL_CERT_FILE") and not k.lower().endswith("_proxy")}
    env["HOME"] = str(tmp_path)
    r = subprocess.run(["sh", "run.sh"], cwd=tmp_path, env=env, capture_output=True, text=True, timeout=150)
    return [" ".join(ln.split()) for ln in r.stdout.splitlines()], r.stdout + r.stderr


@pytest.mark.parametrize("deadline", [False, True])
@pytest.mark.parametrize("program", PROGRAMS)
def test_redirects(servers, cert, tmp_path, program, deadline):
    first, _, asked = servers
    body = "net_by=$(($(date +%s) + 90))\n" if deadline else ""
    out, all_ = run(tmp_path, program, cert / "cert.pem", body + "".join(
        f'get "{first}/{p}" {p}\n' for p in ("text", "full", "host", "path", "away", "relative", "circle", "missing")))
    assert out[:8] == ["text 0 text", "full 0 text", "host 0 text", "path 0 text", "away failed", "relative failed",
                       "circle failed", "missing failed"], all_
    assert any(re.fullmatch(r"redirected to http://localhost:\d+/text \(not https\)", ln) for ln in out), all_
    assert "too many redirects" in out, all_
    assert asked == [], all_


@pytest.mark.parametrize("program", PROGRAMS)
def test_an_unknown_certificate_is_refused(servers, tmp_path, program):
    out, all_ = run(tmp_path, program, None, f'get "{servers[0]}/text" text\n')
    assert out[0] == "text failed", all_


@pytest.mark.parametrize("program", PROGRAMS)
def test_the_deadline_ends_a_server_that_never_answers(servers, cert, tmp_path, program):
    start = time.monotonic()
    out, all_ = run(tmp_path, program, cert / "cert.pem", f'net_by=$(($(date +%s) + 3))\nget "{servers[0]}/stall" stall\n')
    assert out[0] == "stall failed" and time.monotonic() - start < 9, all_
