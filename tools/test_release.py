"""Tests for tools/release.py: python -m pytest tools/test_release.py (or python tools/test_release.py)

Fake assets (shaped like install/tests/make_fixtures.py's), a real run of release.py --dry-run
--dl-out, and --draft against a fake GitHub on 127.0.0.1. No network, no token needed."""
import contextlib, filecmp, hashlib, http.server, io, json, os, re, subprocess, sys, tarfile, tempfile, threading
import types, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(REPO, "install", "tests"))
import release  # noqa: E402
import make_manifest  # noqa: E402  (release.py put install/ on the path)
import make_fixtures  # noqa: E402

NAMES = ["cinder-windows-x86_64.zip", "vpcore-windows-x86_64.dll", "CinderInstaller-windows-x86_64.exe",
         "cinder-linux-x86_64.tar.gz", "CinderInstaller-macos-arm64.zip"]
VERSION, BUILD, RELEASED = "0.9.0", "0.9.0+fake", "2026-12-18T00:00:00Z"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fake_dist(root, names=NAMES, version=VERSION):
    """Release assets like make_fixtures.py writes them (smaller, no Phoenix packages)."""
    dist = os.path.join(root, "dist")
    os.makedirs(dist, exist_ok=True)
    for name in names:
        buf = io.BytesIO()
        if name == "cinder-windows-x86_64.zip":
            with zipfile.ZipFile(buf, "w") as z:
                z.writestr("Cinder.exe", b"MZ fake Cinder launcher")
                z.writestr("_internal/base_library.zip", b"fake")
        elif name == "cinder-linux-x86_64.tar.gz":
            with tarfile.open(fileobj=buf, mode="w:gz") as t:
                for n, data in (("libcinder.so", make_fixtures.ELF_X64), ("patcher/linux.py", b"# fake\n"),
                                ("VERSION", f"{version}+fake\n".encode())):
                    info = tarfile.TarInfo(n)
                    info.size = len(data)
                    t.addfile(info, io.BytesIO(data))
        elif name == "CinderInstaller-macos-arm64.zip":
            with zipfile.ZipFile(buf, "w") as z:
                z.writestr("Cinder Installer.app/Contents/MacOS/CinderInstaller", b"fake installer")
                z.writestr("Cinder Installer.app/Contents/Info.plist", make_fixtures.PLIST.format(v=f"{version}+fake"))
        else:
            buf.write(b"MZ fake " + name.encode())
        with open(os.path.join(dist, name), "wb") as f:
            f.write(buf.getvalue())
    compat = os.path.join(root, "compat.json")
    with open(compat, "w") as f:
        json.dump({"_doc": ["test"], "windows-x86_64": {"unlisted": "try", "builds": {
            "2.0.101652": {"status": "partial", "cinder": "0.8.0", "gate": False}}}}, f)
    return dist, compat


def run_release(*args):
    env = {k: v for k, v in os.environ.items() if k != "GITHUB_TOKEN"}
    return subprocess.run([sys.executable, os.path.join(HERE, "release.py"), *args],
                          capture_output=True, text=True, env=env, timeout=300)


def test_asset_names_from_docs():
    names = release.asset_names()
    assert names == NAMES, names
    # PROGRESS.md calls the macOS download CinderInstaller.dmg; docs/install.md (the authority) a .zip
    assert "CinderInstaller.dmg" not in names
    for n in names:
        make_manifest.classify(n)


def test_group_commits():
    groups, other = release.group_commits([
        "feat(installer): one-line installers",
        "fix: keep the map.",
        "perf(core): faster scan",
        "plugin(NoTrack): block science",
        "plugins(HideMedia): older spelling",
        "feat!: drop the old settings",
        "fix(core): x\n\nBREAKING CHANGE: settings move",
        'Revert "feat: a thing"',
        "docs: explain",
        "chore: tidy",
        "Some old title",
    ])
    assert groups["feat"] == ["One-line installers (installer)", "Drop the old settings"]
    assert groups["fix"] == ["Keep the map", "Faster scan (core)", "X (core)", 'Reverted "feat: a thing"']
    assert groups["plugin"] == ["**NoTrack**: Block science", "**HideMedia**: Older spelling"]
    assert groups["breaking"] == ["Drop the old settings", "X (core)"]
    assert other == 3
    notes = release.release_notes("1.2.3", ["feat: a", "docs: b"], "v1.2.2", NAMES)
    assert notes.startswith("Cinder 1.2.3.\n") and "Changes since v1.2.2." in notes
    assert "### New\n\n- A\n" in notes and "Also 1 other change " in notes and "### Fixed" not in notes
    assert "https://cinder.inimi.dev/dl/install.sh" in notes and "\u2014" not in notes


def _tree(root):
    out = []
    for d, _, fs in os.walk(root):
        out += [os.path.relpath(os.path.join(d, f), root).replace(os.sep, "/") for f in fs]
    return sorted(out)


def test_dry_run_and_dl_out(tmp_path):
    root = str(tmp_path)
    dist, compat = fake_dist(root)
    out, dl_out = os.path.join(root, "out"), os.path.join(root, "dl")
    r = run_release("--dist", dist, "--compat", compat, "--out", out, "--dl-out", dl_out,
                    "--version", VERSION, "--build", BUILD, "--released", RELEASED)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "Dry run: nothing was sent anywhere" in r.stdout and "MISSING" not in r.stdout
    assert "Warnings:" not in r.stdout, r.stdout

    # the GitHub assets: exactly the docs names plus SHA256SUMS, same bytes as the inputs and dl/<version>/
    assets = os.path.join(out, "assets")
    assert sorted(os.listdir(assets)) == sorted(NAMES + ["SHA256SUMS"])
    sums = open(os.path.join(assets, "SHA256SUMS"), "rb").read()
    assert b"\r" not in sums
    lines = sums.decode().splitlines()
    assert [ln.split("  ")[1] for ln in lines] == NAMES
    for ln in lines:
        digest, name = ln.split("  ")
        data = open(os.path.join(assets, name), "rb").read()
        assert sha(data) == digest, name
        assert data == open(os.path.join(dist, name), "rb").read(), name
        assert data == open(os.path.join(out, "dl", VERSION, name), "rb").read(), name

    # the /dl tree: what make_manifest.py writes for the same inputs, and --dl-out is a copy of it
    want = ["SHA256SUMS", "install.ps1", "install.sh", "manifest.json", "manifest.txt"] + [f"{VERSION}/{n}" for n in NAMES]
    assert _tree(dl_out) == sorted(want), _tree(dl_out)
    ref = os.path.join(root, "ref")
    make_manifest.make(dist, ref, compat, version=VERSION, build=BUILD, now=RELEASED)
    for rel in want:
        assert filecmp.cmp(os.path.join(ref, rel), os.path.join(dl_out, rel), shallow=False), rel
        assert filecmp.cmp(os.path.join(out, "dl", rel), os.path.join(dl_out, rel), shallow=False), rel
    man = json.load(open(os.path.join(dl_out, "manifest.json"), encoding="utf-8"))
    assert man["version"] == VERSION and man["build"] == BUILD and man["missing"] == [
        "windows-aarch64", "linux-aarch64", "macos-x86_64"]
    for f in man["files"]:
        assert sha(open(os.path.join(dl_out, f["url"]), "rb").read()) == f["sha256"], f["name"]
    assert b"\r\n" not in open(os.path.join(dl_out, "install.sh"), "rb").read()
    assert b"\r\n" in open(os.path.join(dl_out, "install.ps1"), "rb").read()
    assert "CINDER_DEFAULT_BASE=https://cinder.inimi.dev/dl" in open(os.path.join(dl_out, "install.sh"), encoding="utf-8").read()
    notes = open(os.path.join(out, "notes.md"), encoding="utf-8").read()
    assert notes.startswith(f"Cinder {VERSION}.") and "SHA256SUMS" in notes


def test_missing_and_wrong_names(tmp_path):
    root = str(tmp_path)
    dist, compat = fake_dist(os.path.join(root, "a"), names=NAMES[:3])
    r = run_release("--dist", dist, "--compat", compat, "--out", os.path.join(root, "out-a"),
                    "--version", VERSION, "--build", BUILD)
    assert r.returncode == 0, r.stderr
    assert re.search(r"cinder-linux-x86_64\.tar\.gz +MISSING", r.stdout)
    assert re.search(r"CinderInstaller-macos-arm64\.zip +MISSING", r.stdout)
    assert sorted(os.listdir(os.path.join(root, "out-a", "assets"))) == sorted(NAMES[:3] + ["SHA256SUMS"])

    dmg = os.path.join(root, "CinderInstaller.dmg")
    open(dmg, "wb").write(b"fake dmg")
    r = run_release("--dist", dist, "--asset", dmg, "--compat", compat, "--out", os.path.join(root, "out-b"),
                    "--version", VERSION)
    assert r.returncode != 0 and "not a release asset name" in r.stderr, r.stderr
    # PATH=NAME renames a prebuilt file to its asset name
    mac = os.path.join(root, "CinderInstaller.zip")
    open(mac, "wb").write(open(os.path.join(fake_dist(os.path.join(root, "m"))[0], NAMES[4]), "rb").read())
    r = run_release("--dist", dist, "--asset", f"{mac}={NAMES[4]}", "--compat", compat,
                    "--out", os.path.join(root, "out-c"), "--version", VERSION)
    assert r.returncode == 0, r.stderr
    assert os.path.isfile(os.path.join(root, "out-c", "assets", NAMES[4]))
    # a build that says it is another version is warned about (and stops --draft)
    old, _ = fake_dist(os.path.join(root, "old"), names=[NAMES[3]], version="0.8.0")
    r = run_release("--dist", old, "--compat", compat, "--out", os.path.join(root, "out-d"), "--version", VERSION)
    assert r.returncode == 0 and "says it is Cinder 0.8.0+fake, the release is 0.9.0" in r.stdout, r.stdout


def test_draft_needs_token(tmp_path):
    dist, compat = fake_dist(str(tmp_path))
    r = run_release("--dist", dist, "--compat", compat, "--out", os.path.join(str(tmp_path), "o"),
                    "--version", VERSION, "--draft")
    assert r.returncode == 2 and "GITHUB_TOKEN" in r.stderr
    r = run_release("--dist", dist, "--dry-run", "--draft")
    assert r.returncode == 2 and "not allowed with" in r.stderr


TOKEN = "ghp_TESTTOKEN_must_never_be_printed"


class FakeGitHub(http.server.BaseHTTPRequestHandler):
    """Just enough of the REST API: releases, commits, uploads, asset downloads (redirected to a
    'storage' path the way GitHub does)."""
    state = None

    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth(self):
        self.state["auth"].append((self.path.split("?")[0], self.headers.get("Authorization")))

    def do_GET(self):
        self._auth()
        s, base = self.state, f"http://127.0.0.1:{self.server.server_port}"
        if self.path.startswith("/repos/o/r/commits/"):
            return self._json(200 if self.path.endswith(s["head"]) else 422, {"message": "No commit found"})
        if self.path.startswith("/repos/o/r/releases?"):
            return self._json(200, s["existing"])
        m = re.fullmatch(r"/repos/o/r/releases/assets/(\d+)", self.path)
        if m:
            assert self.headers.get("Accept") == "application/octet-stream"
            self.send_response(302)
            self.send_header("Location", f"{base}/storage/{m[1]}?sig=abc")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        m = re.fullmatch(r"/storage/(\d+)\?sig=abc", self.path)
        if m:
            name, data = s["assets"][int(m[1])]
            if name == s.get("corrupt"):
                data = data[:-1] + bytes([data[-1] ^ 1])
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self._json(404, {"message": "Not Found"})

    def do_POST(self):
        self._auth()
        s, base = self.state, f"http://127.0.0.1:{self.server.server_port}"
        data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path == "/repos/o/r/releases":
            s["release"] = json.loads(data)
            return self._json(201, {"id": 1, "draft": s["release"]["draft"], "html_url": "https://github.example/o/r/releases/1",
                                    "upload_url": f"{base}/uploads/repos/o/r/releases/1/assets{{?name,label}}"})
        m = re.fullmatch(r"/uploads/repos/o/r/releases/1/assets\?name=([^&]+)", self.path)
        if m and m[1] == s.get("fail_upload"):
            return self._json(500, {"message": "Server Error"})
        if m:
            i = len(s["assets"])
            s["assets"].append((m[1], data))
            return self._json(201, {"id": i, "name": m[1], "size": len(data), "state": "uploaded",
                                    "digest": f"sha256:{sha(data)}", "url": f"{base}/repos/o/r/releases/assets/{i}"})
        self._json(404, {"message": "Not Found"})


@contextlib.contextmanager
def fake_github(**state):
    st = {"auth": [], "assets": [], "existing": [], "head": "", **state}
    handler = type("H", (FakeGitHub,), {"state": st})
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        yield st, f"http://127.0.0.1:{srv.server_port}"
    finally:
        srv.shutdown()
        srv.server_close()


def _plan(root, names=NAMES):
    dist, compat = fake_dist(root, names=names)
    args = types.SimpleNamespace(dist=dist, asset=None, out=os.path.join(root, "out"), compat=compat, version=VERSION,
                                 build=BUILD, released=RELEASED, repo="o/r", allow_missing=False, draft=True, dl_out=None)
    return release.build(args), args


def test_draft_against_fake_github(tmp_path):
    plan, args = _plan(str(tmp_path))
    plan["head"] = "a" * 40
    with fake_github(head=plan["head"]) as (st, api):
        gh = release.GitHub("o/r", TOKEN, api=api)
        out = io.StringIO()
        assert release.draft_problems(dict(plan, dirty=False), args, gh) in ([], [
            "the tree has uncommitted changes (the version and tag would not match a commit)"])
        rel, bad = release.make_draft(plan, args, gh, out=out)
        assert bad == [], bad
        assert st["release"] == {"tag_name": "v0.9.0", "target_commitish": "a" * 40, "name": "Cinder 0.9.0",
                                 "body": plan["notes"], "draft": True, "prerelease": False}
        assert [n for n, _ in st["assets"]] == NAMES + ["SHA256SUMS"]
        for (name, data), row in zip(st["assets"], plan["assets"]):
            assert data == open(row["path"], "rb").read(), name
        # the token goes to the API only, never to the storage the downloads redirect to
        for path, auth in st["auth"]:
            assert auth == (None if path.startswith("/storage/") else f"Bearer {TOKEN}"), (path, auth)
        assert any(p.startswith("/storage/") for p, _ in st["auth"])
        assert TOKEN not in out.getvalue()

    with fake_github(head=plan["head"], corrupt="vpcore-windows-x86_64.dll") as (st, api):
        rel, bad = release.make_draft(plan, args, release.GitHub("o/r", TOKEN, api=api), out=io.StringIO())
        assert len(bad) == 1 and bad[0].startswith("vpcore-windows-x86_64.dll: downloaded back"), bad

    # an upload that fails does not stop the others; the draft exists, so every file is accounted for
    with fake_github(head=plan["head"], fail_upload="cinder-linux-x86_64.tar.gz") as (st, api):
        rel, bad = release.make_draft(plan, args, release.GitHub("o/r", TOKEN, api=api), out=io.StringIO())
        assert bad == ["cinder-linux-x86_64.tar.gz: POST /uploads/repos/o/r/releases/1/assets: HTTP 500 Server Error"], bad
        assert [n for n, _ in st["assets"]] == [n for n in NAMES + ["SHA256SUMS"] if n != "cinder-linux-x86_64.tar.gz"]


def test_draft_refuses(tmp_path):
    plan, args = _plan(str(tmp_path), names=NAMES[:3])
    plan["head"] = "b" * 40
    existing = [{"tag_name": "v0.9.0", "draft": True, "html_url": "https://github.example/o/r/releases/9"}]
    with fake_github(head="c" * 40, existing=existing) as (st, api):
        problems = release.draft_problems(plan, args, release.GitHub("o/r", TOKEN, api=api))
    text = "\n".join(problems)
    assert "missing assets: cinder-linux-x86_64.tar.gz, CinderInstaller-macos-arm64.zip" in text
    assert "is not on GitHub yet: push it first" in text
    assert "already has a draft for v0.9.0" in text
    assert "release" not in st and TOKEN not in text
    args.allow_missing = True
    with fake_github(head=plan["head"]) as (st, api):
        problems = release.draft_problems(dict(plan, dirty=False), args, release.GitHub("o/r", TOKEN, api=api))
    assert not [p for p in problems if "missing" in p or "GitHub" in p], problems


def test_errors_do_not_print_the_token(tmp_path):
    with fake_github() as (st, api):
        gh = release.GitHub("o/r", TOKEN, api=api)
        try:
            gh.request("GET", "/repos/o/r/nothing")
            raise AssertionError("no error")
        except release.GitHubError as e:
            assert "HTTP 404 Not Found" in str(e) and TOKEN not in str(e) and TOKEN not in repr(e)


if __name__ == "__main__":   # without pytest
    import pathlib
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    for n, f in tests:
        if "tmp_path" in f.__code__.co_varnames[:f.__code__.co_argcount]:
            f(pathlib.Path(tempfile.mkdtemp(prefix="cinder-release-test-")))
        else:
            f()
        print(f"ok  {n}")
    print(f"{len(tests)} passed")
