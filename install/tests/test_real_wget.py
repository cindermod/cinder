"""install.sh's download functions with the real wget and wget2 (test_https_only.py has a stand-in): https servers
on this computer, with a certificate made for the run. Downloads only; nothing is installed.
Needs openssl and one of the two.  python3 -m pytest -rs install/tests/test_real_wget.py
"""
import http.server
import os
import re
import shutil
import socket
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
            path, body = self.path.split("?")[0], b""
            if self.server is made[2]:
                asked.append(path)
            to = {"/full": f"{second}/deep/text?key=SECRET", "/host": second[6:] + "/text", "/path": "/text", "/away": f"{plain}/text?key=SECRET",
                  "/relative": "text", "/circle": "/circle", "/far": f"{second}/away",
                  "/bare": "/text"}.get(path)
            if path == "/stall":
                time.sleep(12)
            if count[0] > MOST_REQUESTS:
                self.send_response(500)
            elif to:
                self.send_response(302)
                self.send_header("Location", to)
                if path != "/bare":     # (a short page comes with most redirects; it must never be taken for the file)
                    body = b"<html>moved</html>\n"
            elif path in ("/text", "/deep/text"):
                body = b"text\n"
                self.send_response(200)
            else:
                self.send_response(404)
            self.send_header("Set-Cookie", "session=SECRET; Path=/")    # (must not get into the log)
            self.send_header("X-Made-Up", "SECRET")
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


def tls_server(cert, lowest, highest):
    """An https server that only speaks these versions. (Level 0: OpenSSL 3 has no 1.0 and 1.1 otherwise.)"""
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Length", "5")
            self.end_headers()
            self.wfile.write(b"text\n")

        def log_message(self, *args):
            pass

    class Server(http.server.ThreadingHTTPServer):
        daemon_threads, block_on_close = True, False

        def handle_error(self, *args):
            pass
    c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    c.load_cert_chain(cert / "cert.pem", cert / "key.pem")
    c.set_ciphers("DEFAULT@SECLEVEL=0")
    c.minimum_version, c.maximum_version = lowest, highest
    s = Server(("127.0.0.1", 0), Handler)
    s.socket = c.wrap_socket(s.socket, server_side=True, do_handshake_on_connect=False)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s


def offered(program, *options):
    """The TLS versions a wget offers, from its first message."""
    with socket.create_server(("127.0.0.1", 0)) as listener:
        listener.settimeout(20)
        p = subprocess.Popen([program, "-q", "-O", os.devnull, "--tries=1", *options, f"https://localhost:{listener.getsockname()[1]}/"],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            c, _ = listener.accept()
            with c, c.makefile("rb") as f:
                c.settimeout(20)
                head = f.read(5)
                b = f.read(int.from_bytes(head[3:5], "big"))
        finally:
            p.kill()
            p.wait(20)
    at = 38
    at += 1 + b[at]
    at += 2 + int.from_bytes(b[at:at + 2], "big")
    at += 1 + b[at] + 2
    while at + 4 <= len(b):
        kind, size = int.from_bytes(b[at:at + 2], "big"), int.from_bytes(b[at + 2:at + 4], "big")
        at += 4
        if kind == 43:
            return {b[i:i + 2].hex() for i in range(at + 1, at + size, 2)} & {"0300", "0301", "0302", "0303", "0304"}
        at += size
    return {b[4:6].hex()}


def run(tmp_path, program, trust, body):
    found = shutil.which(program)
    if not found:
        pytest.skip(f"no {program}")
    with open(os.path.join(HERE, "..", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    functions = "\n".join(re.search(rf"^{n}\(\) {{.*?^}}", text, re.M | re.S).group(0) for n in ("fetch", "wget_https", "wget_tls", "by_deadline", "limited"))
    functions += "\n" + re.search(r"^web_site\(\) .*$", text, re.M).group(0)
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
        f'get "{first}/{p}" {p}\n' for p in ("text", "full", "host", "path", "away", "far", "relative", "circle", "missing", "bare")))
    # (wget_https follows no relative one for wget; wget2 does it by itself)
    assert out[:10] == ["text 0 text", "full 0 text", "host 0 text", "path 0 text", "away failed", "far failed",
                       "relative failed" if program == "wget" else "relative 0 text", "circle failed", "missing failed",
                       "bare 0 text"], all_
    if program == "wget":
        assert sum(bool(re.fullmatch(r"redirected to http://localhost:\d+ \(not https\)", ln)) for ln in out) == 2, all_
        assert "too many redirects" in out and "HTTP/1.0 302" in out and "HTTP/1.0 200" in out, all_
    else:
        assert sum(ln.startswith("nothing came: ") for ln in out) == 3, all_
    assert "SECRET" not in all_ and "Cookie" not in all_, all_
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


@pytest.mark.parametrize("program", PROGRAMS)
def test_only_tls_1_2_and_newer(cert, tmp_path, program):
    v = ssl.TLSVersion
    made = [tls_server(cert, a, b) for a, b in ((v.TLSv1, v.TLSv1_1), (v.TLSv1_2, v.TLSv1_2), (v.TLSv1_3, v.TLSv1_3))]
    try:
        out, all_ = run(tmp_path, program, cert / "cert.pem", "".join(
            f'get "https://localhost:{s.server_port}/text" {n}\n' for s, n in zip(made, ("old", "1.2", "1.3"))))
    finally:
        for s in made:
            s.shutdown()
            s.server_close()
    assert out[:3] == ["old failed", "1.2 0 text", "1.3 0 text"], all_


@pytest.mark.parametrize("program", PROGRAMS)
def test_the_option_leaves_exactly_1_2_and_1_3(tmp_path, program):
    out, all_ = run(tmp_path, program, None, "wget_tls\n")
    # what the installer gives this one, and for a wget2 with GnuTLS also what the first wget2 gets
    values, old = {out[0]}, "NORMAL:-VERS-SSL3.0:-VERS-TLS1.0:-VERS-TLS1.1"
    assert out[0] in ("TLSv1_2", old), all_
    if program == "wget2" and "+ssl/gnutls" in subprocess.run([program, "--version"], capture_output=True, text=True, timeout=20).stdout:
        values.add(old)
    # (without this the test would also pass where an older version can never be offered)
    print(program, "without the option:", sorted(offered(program)))
    for value in sorted(values):
        assert offered(program, "--secure-protocol=" + value) == {"0303", "0304"}, value


@pytest.mark.parametrize("program", PROGRAMS)
def test_the_real_programs_pass_the_check_for_old_ones(tmp_path, program):
    with open(os.path.join(HERE, "..", "install.sh"), encoding="utf-8") as f:
        fits = re.search(r"^wget_fits\(\) .*$", f.read(), re.M).group(0)
    out, all_ = run(tmp_path, program, None, fits + """
wget_fits && echo fits
wget --https-only --secure-protocol=TLSv9 --max-redirect=0 --version >/dev/null 2>&1; echo "unknown value $?"
""")
    assert out[0] == "fits", all_
    if program == "wget":       # (wget2 only looks at the value when it connects, see wget_tls)
        assert out[1] != "unknown value 0", all_
