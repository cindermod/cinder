"""patcher/net.py against a real https server on this computer: only a certificate that is right in every
way gets a request. The certificates and the key are made-up ones nobody trusts; their issuer "ca" is
trusted only where a test says so."""
import http.server
import logging
import os
import re
import socket
import ssl
import sys
import threading
import time
import types
import urllib.error
import urllib.request

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path[:0] = [os.path.join(REPO, "launcher"), os.path.join(REPO, "patcher"), os.path.join(REPO, "tools")]
import discord_manifests  # noqa: E402
import mapapply  # noqa: E402
import net  # noqa: E402
import release  # noqa: E402
import updater  # noqa: E402

BAD = ["wrong name", "expired", "unknown issuer"]


@pytest.fixture(params=["as here", "without truststore"])
def trust(request, monkeypatch):
    """Windows' own check where this Python has truststore, and Python's, which is used without it."""
    if request.param == "without truststore":
        monkeypatch.setitem(sys.modules, "truststore", None)


@pytest.fixture
def serve(tmp_path):
    """serve(certificate) -> its https address. .hits: the requests that arrived there."""
    servers = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            serve.hits.append(self.path)
            if serve.redirect:
                self.send_response(302)
                self.send_header("Location", serve.redirect)
                self.end_headers()
                return
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"hello")

        def log_message(self, *args):
            pass

    def serve(name):        # None: plain http
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        if name:
            (tmp_path / "server.pem").write_text(CERTS[name] + KEY)
            ctx.load_cert_chain(tmp_path / "server.pem")
            ctx.set_alpn_protocols(["http/1.1"])
        family, _, _, _, address = socket.getaddrinfo("localhost", 0, type=socket.SOCK_STREAM)[0]

        class Server(http.server.ThreadingHTTPServer):
            address_family = family
            daemon_threads = True

            def finish_request(self, request, client):      # in the connection's own thread
                request.settimeout(20)
                if not name:
                    return super().finish_request(request, client)
                try:
                    with ctx.wrap_socket(request, server_side=True) as s:
                        serve.spoke = s.selected_alpn_protocol()
                        super().finish_request(s, client)
                except OSError:         # the client hung up: that is what most tests want
                    pass
        s = Server(address[:2], Handler)
        servers.append(s)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        return f"http{'s' if name else ''}://localhost:{s.server_address[1]}/x"
    serve.hits, serve.redirect, serve.spoke = [], None, None
    yield serve
    for s in servers:
        s.shutdown()
        s.server_close()


def trusting_the_test_issuer():
    ctx = net.context()
    ctx.load_verify_locations(cadata=CERTS["ca"])
    return ctx


def test_a_right_certificate_is_accepted(serve, trust):
    """The control: with its issuer trusted this server is fine, so the others are refused for their own fault."""
    with net.build_opener(ctx=trusting_the_test_issuer()).open(serve("good"), timeout=20) as r:
        assert r.read() == b"hello"
    assert serve.hits == ["/x"] and serve.spoke == "http/1.1"


@pytest.mark.parametrize("bad", BAD)
def test_a_wrong_certificate_is_refused_before_anything_is_sent(serve, trust, bad):
    url = serve(bad)
    with pytest.raises(OSError) as e:
        net.build_opener(ctx=trusting_the_test_issuer()).open(url, timeout=20)
    assert net.untrusted(e.value) and serve.hits == []


@pytest.mark.parametrize("ask", [
    lambda url: net.urlopen(url, timeout=20),
    lambda url: updater.open_url(url, timeout=20),
    lambda url: mapapply._get(url, 100, time.monotonic() + 20),
], ids=["net", "updater", "maps"])
def test_every_download_refuses_an_issuer_this_computer_does_not_trust(serve, trust, ask):
    url = serve("good")
    with pytest.raises(OSError) as e:
        ask(url)
    assert net.untrusted(e.value) and serve.hits == []


def ask_discord(url, monkeypatch):
    monkeypatch.setattr(discord_manifests, "allowed", lambda asked, where: asked == url)
    return discord_manifests._open(urllib.request.Request(url)).read()


def ask_github(url, monkeypatch):
    base, _, name = url.rpartition("/")
    return release.GitHub("o/r", "made-up", api=base).request("GET", "/" + name, raw=True).read()


ASK = {"updater": lambda url, _: updater.open_url(url, timeout=20)[0].read(),
       "maps": lambda url, _: mapapply._get(url, 100, time.monotonic() + 20),
       "Discord's packages": ask_discord, "GitHub's API": ask_github}


@pytest.mark.parametrize("ask", ASK.values(), ids=ASK)
def test_a_root_that_python_does_not_see_is_no_error(serve, monkeypatch, ask):
    """A new Windows: the server's root certificate isn't in the store yet, so Python's own check refuses a good server.
    Windows' check fetches it. Here only the system's check gets to know the issuer, and every download has to use that one."""
    url = serve("good")
    with pytest.raises(urllib.error.URLError) as e:         # the control: the very error, from Python's own check
        urllib.request.urlopen(url, timeout=20, context=ssl.create_default_context())
    assert e.value.reason.verify_code in (20, 21) and serve.hits == []      # (no local issuer, or nobody for the first one)
    system = trusting_the_test_issuer()
    monkeypatch.setattr(net, "context", lambda: system)
    assert ask(url, monkeypatch) == b"hello"


@pytest.mark.parametrize("bad", BAD)
@pytest.mark.parametrize("ask", ASK.values(), ids=ASK)
def test_and_a_wrong_certificate_stays_one(serve, monkeypatch, ask, bad):
    url, system = serve(bad), trusting_the_test_issuer()
    monkeypatch.setattr(net, "context", lambda: system)
    with pytest.raises((OSError, release.GitHubError)):
        ask(url, monkeypatch)
    assert serve.hits == []


def test_the_user_reads_what_to_do(serve, tmp_path, monkeypatch):
    """update.json is what the Updater page shows."""
    paths = updater.Paths(str(tmp_path / "Cinder"))
    os.makedirs(paths.app)
    monkeypatch.setattr(updater, "base_of", lambda cfg, record: serve("good").rsplit("/", 1)[0])
    st, m, _ = updater.check(paths, {}, {}, "2.0.7")
    assert m is None and st["state"] == "failed"
    assert st["error"] == "Cinder could not check for updates.\n" + net.UNTRUSTED
    assert not re.search(r"SSL|urlopen|CERTIFICATE|Errno", st["error"])


@pytest.mark.parametrize("url", ["http://example.invalid/x", "HTTP://example.invalid/x", "http://127.0.0.1@example.invalid/x",
                                 "http://localhost.example.invalid/x", "ftp://example.invalid/x",
                                 "file:///" + os.path.abspath(__file__).replace(os.sep, "/")])
def test_an_address_has_to_be_https(url):
    with pytest.raises(OSError, match="not https"):
        net.urlopen(url, timeout=5)
    with pytest.raises(OSError, match="not https"):
        mapapply._get(url, 100, time.monotonic() + 5)


def test_so_has_every_address_it_leads_to(serve):
    """Here an https server points to an http one, on this computer or elsewhere."""
    plain = serve(None)
    for there in (plain, "http://example.invalid/x", "ftp://example.invalid/x"):
        serve.redirect, serve.hits[:] = there, []
        for redirects in (None, updater._HttpsOnly("https://localhost/x")):
            with pytest.raises(OSError, match="redirected to .* .not https"):
                net.build_opener(redirects, ctx=trusting_the_test_issuer()).open(serve("good"), timeout=20)
        assert serve.hits == ["/x", "/x"]       # the https server alone


@pytest.mark.parametrize("ask", [
    lambda base: mapapply._get(base + "/x", 100, time.monotonic() + 20),
    lambda base: mapapply._load(base + "/one.json"),
    lambda base: mapapply.hosted_maps(base, {"platform": "linux", "arch": "x64"}, deadline=20),
], ids=["_get", "one map", "index.json"])
def test_the_maps_follow_no_redirect_to_http(serve, monkeypatch, ask):
    """index.json isn't signed, so nobody on the way may answer for it."""
    trusting = trusting_the_test_issuer()
    monkeypatch.setattr(net, "context", lambda: trusting)
    base = serve("good").rsplit("/", 1)[0]
    serve.redirect = serve(None)
    with pytest.raises(OSError, match="redirected to http:.* .not https"):
        ask(base)
    assert len(serve.hits) == 1         # the https server alone


def test_an_https_redirect_is_followed(serve):
    end = serve("good")
    first = serve("good")
    serve.redirect = end + "2"

    class Once(net.HttpsOnly):
        def redirect_request(self, *args):
            serve.redirect = None
            return super().redirect_request(*args)
    with net.build_opener(Once(), ctx=trusting_the_test_issuer()).open(first, timeout=20) as r:
        assert r.read() == b"hello"
    assert serve.hits == ["/x", "/x2"]


@pytest.mark.parametrize("name", ["good", *BAD])
def test_a_mac_takes_the_certificates_of_this_file(name):
    """Its own check wants at most 825 days, except in one from before July 2019. Else every server here is refused for that."""
    dates = re.search(rb"\x17\x0d(\d{6})\d{6}Z(?:\x17\x0d|\x18\x0f)\d+Z", ssl.PEM_cert_to_DER_cert(CERTS[name]))
    assert dates and dates[1] < b"190701"


def test_this_computer_may_be_asked_over_http(serve):
    assert net.urlopen(serve(None), timeout=20).read() == b"hello"


@pytest.mark.parametrize("system", ["win32", "darwin"])
def test_a_missing_truststore_is_in_the_log_once(monkeypatch, caplog, system):
    monkeypatch.setattr(net, "sys", types.SimpleNamespace(platform=system))     # (net's alone: ssl reads it too)
    monkeypatch.setitem(sys.modules, "truststore", None)
    monkeypatch.setattr(net, "_said", set())
    with caplog.at_level(logging.WARNING, logger="cinder"):
        assert [net.context().verify_mode for _ in range(3)] == [ssl.CERT_REQUIRED] * 3
    assert len(caplog.records) == 1 and "truststore" in caplog.text


def test_other_errors_keep_their_own_words():
    e = OSError("disk full")
    assert not net.untrusted(e) and net.why(e) == "disk full"


def test_the_check_is_always_on(trust):
    ctx = net.context()
    assert ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname is True
    assert ctx.minimum_version >= ssl.TLSVersion.TLSv1_2


@pytest.mark.parametrize("system, ours", [("MINIMUM_SUPPORTED", "TLSv1_2"), ("TLSv1_2", "TLSv1_2"),
                                          ("TLSv1_3", "TLSv1_3"), ("MAXIMUM_SUPPORTED", "TLSv1_3")])
def test_tls_is_1_2_or_what_the_system_wants_beyond_that(monkeypatch, system, ours):
    """Ubuntu's Python leaves MINIMUM_SUPPORTED in its default context. (truststore's takes the same setting:
    test_the_check_is_always_on, on Windows.)"""
    made = ssl.create_default_context()
    made.minimum_version = ssl.TLSVersion[system]
    monkeypatch.setitem(sys.modules, "truststore", None)
    monkeypatch.setattr(ssl, "create_default_context", lambda: made)
    assert net.context() is made and made.minimum_version == ssl.TLSVersion[ours]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' own check")
def test_windows_is_asked():
    truststore = pytest.importorskip("truststore")
    assert type(net.context()) is truststore.SSLContext


def test_nothing_opens_a_url_past_net():
    """A new download has to go through net.py too, or it fails on a new Windows."""
    found = []
    for folder in ("launcher", "patcher"):
        for name in sorted(os.listdir(os.path.join(REPO, folder))):
            if name.endswith(".py") and name != "net.py":
                with open(os.path.join(REPO, folder, name), encoding="utf-8") as f:
                    for i, line in enumerate(f, 1):
                        if re.search(r"urllib\.request\.(urlopen|build_opener|HTTPSHandler|urlretrieve)|from urllib|http\.client|import requests|"
                                     r"_create_unverified|CERT_NONE|check_hostname", line):
                            found.append(f"{folder}/{name}:{i}: {line.strip()}")
    assert found == []


def test_every_tool_that_opens_a_url_lets_the_system_check():
    """Where a tool opens one, that line or the one before it names net.context()."""
    found, seen = [], 0
    for folder in ("tools", "install", "installer"):
        for name in sorted(os.listdir(os.path.join(REPO, folder))):
            if name.endswith(".py") and not name.startswith("test_"):
                with open(os.path.join(REPO, folder, name), encoding="utf-8") as f:
                    lines = [""] + f.read().splitlines()
                for i, line in enumerate(lines):
                    if re.search(r"\b(urlopen|build_opener|urlretrieve|HTTPS?Connection)\(|import requests|_create_unverified|CERT_NONE", line):
                        seen += 1
                        if "net.context()" not in lines[i - 1] + line:
                            found.append(f"{folder}/{name}:{i}: {line.strip()}")
    assert found == [] and seen >= 2


# Made with openssl for this file only. The issuers' keys were thrown away. They begin in January 2019: a Mac refuses a
# server's certificate from July 2019 or later that is good for more than 825 days, whoever issued it.
KEY = ("-----BEGIN EC PRIVATE KEY-----\n"      # private-check: ok (a made-up test key, nobody trusts it)
       """\
MHcCAQEEIOW/LyAt4NN/8OpAp11/kYsRQuQWcN1/ylm4/3+5ur87oAoGCCqGSM49
AwEHoUQDQgAE6kT6gUDw0S/nwIkWWNoRTGdCTh5jRfjdA/0YrptP4KrA1IlxidIg
ye7bL3QISDu4f4WW5a0j5OtS4V9yaZebhQ==
-----END EC PRIVATE KEY-----
""")
CERTS = {
    "ca": """\
-----BEGIN CERTIFICATE-----
MIIBujCCAWGgAwIBAgIUCKlPAkrJy4MKstA7Ko5gbk/GrxMwCgYIKoZIzj0EAwIw
KjEoMCYGA1UEAwwfQ2luZGVyIHRlc3QgY2EsIHRydXN0ZWQgbm93aGVyZTAgFw0x
OTAxMDEwMDAwMDBaGA8yMTI2MTEyODAwMDAwMFowKjEoMCYGA1UEAwwfQ2luZGVy
IHRlc3QgY2EsIHRydXN0ZWQgbm93aGVyZTBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABGonNfLKlx68pddNO3no4x+9NE1l8wGT71aGFF7jOmnxNvPFwyaAflmv3f1r
Vms65IKNAENyyiNugH0mSPvuEDWjYzBhMB0GA1UdDgQWBBRsVEi27IGKGh9GDUl1
ys5vgm1jtzAfBgNVHSMEGDAWgBRsVEi27IGKGh9GDUl1ys5vgm1jtzAPBgNVHRMB
Af8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAKBggqhkjOPQQDAgNHADBEAiAGWnBb
t26VrDF/M6ChWaGnIK9T8sqY7/1S0EcFGOfuZAIgSGvxOJA5Xrl0NH49p3olyzvJ
3GKMhI+8bH0RlztZS3U=
-----END CERTIFICATE-----
""",
    "good": """\
-----BEGIN CERTIFICATE-----
MIIBvDCCAWKgAwIBAgIBCzAKBggqhkjOPQQDAjAqMSgwJgYDVQQDDB9DaW5kZXIg
dGVzdCBjYSwgdHJ1c3RlZCBub3doZXJlMCAXDTE5MDEwMTAwMDAwMFoYDzIxMjYx
MTI4MDAwMDAwWjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggq
hkjOPQMBBwNCAATqRPqBQPDRL+fAiRZY2hFMZ0JOHmNF+N0D/Rium0/gqsDUiXGJ
0iDJ7tsvdAhIO7h/hZblrSPk61LhX3Jpl5uFo4GMMIGJMAwGA1UdEwEB/wQCMAAw
DgYDVR0PAQH/BAQDAgeAMBMGA1UdJQQMMAoGCCsGAQUFBwMBMBQGA1UdEQQNMAuC
CWxvY2FsaG9zdDAdBgNVHQ4EFgQUpu6+cxnLDmUiQVcwUUmihyreVkAwHwYDVR0j
BBgwFoAUbFRItuyBihofRg1JdcrOb4JtY7cwCgYIKoZIzj0EAwIDSAAwRQIhAKDF
vWf56+g7FJL4KPggmZap5fxGR0KiLLdPWsbYKa1rAiBvs/J0VpIrWoSgtmjdppnS
W7uy7lidT85OU5/9cz+bQg==
-----END CERTIFICATE-----
""",
    "wrong name": """\
-----BEGIN CERTIFICATE-----
MIIBxDCCAWqgAwIBAgIBDDAKBggqhkjOPQQDAjAqMSgwJgYDVQQDDB9DaW5kZXIg
dGVzdCBjYSwgdHJ1c3RlZCBub3doZXJlMCAXDTE5MDEwMTAwMDAwMFoYDzIxMjYx
MTI4MDAwMDAwWjAYMRYwFAYDVQQDDA1vdGhlci5pbnZhbGlkMFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAE6kT6gUDw0S/nwIkWWNoRTGdCTh5jRfjdA/0YrptP4KrA
1IlxidIgye7bL3QISDu4f4WW5a0j5OtS4V9yaZebhaOBkDCBjTAMBgNVHRMBAf8E
AjAAMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEFBQcDATAYBgNVHREE
ETAPgg1vdGhlci5pbnZhbGlkMB0GA1UdDgQWBBSm7r5zGcsOZSJBVzBRSaKHKt5W
QDAfBgNVHSMEGDAWgBRsVEi27IGKGh9GDUl1ys5vgm1jtzAKBggqhkjOPQQDAgNI
ADBFAiEAzpk9gwdOxlsbrxHqKFOEZ9eluqjHWQDE1f/N302tr18CICJTErbNPko+
HYaB2A/idWSKKN50qKB41sd6BY4usowu
-----END CERTIFICATE-----
""",
    "expired": """\
-----BEGIN CERTIFICATE-----
MIIBuTCCAWCgAwIBAgIBDTAKBggqhkjOPQQDAjAqMSgwJgYDVQQDDB9DaW5kZXIg
dGVzdCBjYSwgdHJ1c3RlZCBub3doZXJlMB4XDTE5MDEwMTAwMDAwMFoXDTIwMDEw
MTAwMDAwMFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZI
zj0DAQcDQgAE6kT6gUDw0S/nwIkWWNoRTGdCTh5jRfjdA/0YrptP4KrA1IlxidIg
ye7bL3QISDu4f4WW5a0j5OtS4V9yaZebhaOBjDCBiTAMBgNVHRMBAf8EAjAAMA4G
A1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEFBQcDATAUBgNVHREEDTALggls
b2NhbGhvc3QwHQYDVR0OBBYEFKbuvnMZyw5lIkFXMFFJoocq3lZAMB8GA1UdIwQY
MBaAFGxUSLbsgYoaH0YNSXXKzm+CbWO3MAoGCCqGSM49BAMCA0cAMEQCID0PNj5n
IwDQck+knxZVBFpuux3EYveadyQyFideXPxpAiBo5mBN6r+PcGTF/pzmGb0sWq1M
QXb/HAVVM9cmXJb+Gw==
-----END CERTIFICATE-----
""",
    "unknown issuer": """\
-----BEGIN CERTIFICATE-----
MIIBvTCCAWOgAwIBAgIBDjAKBggqhkjOPQQDAjArMSkwJwYDVQQDDCBDaW5kZXIg
dGVzdCBjYTIsIHRydXN0ZWQgbm93aGVyZTAgFw0xOTAxMDEwMDAwMDBaGA8yMTI2
MTEyODAwMDAwMFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYI
KoZIzj0DAQcDQgAE6kT6gUDw0S/nwIkWWNoRTGdCTh5jRfjdA/0YrptP4KrA1Ilx
idIgye7bL3QISDu4f4WW5a0j5OtS4V9yaZebhaOBjDCBiTAMBgNVHRMBAf8EAjAA
MA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEFBQcDATAUBgNVHREEDTAL
gglsb2NhbGhvc3QwHQYDVR0OBBYEFKbuvnMZyw5lIkFXMFFJoocq3lZAMB8GA1Ud
IwQYMBaAFJ0DKrTB2OsEVS/gE7zUHDaslkYuMAoGCCqGSM49BAMCA0gAMEUCIGqp
oVmS8iI0o0yl34CMM8HNA836rsxZl9mpjOn++YhrAiEAmnhaT4J7UsBqqU13Jc5f
dTTXRYCfTJem0YmfyRho2eQ=
-----END CERTIFICATE-----
""",
}
