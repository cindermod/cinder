"""The newest installer for an older one (launcher/newest.py). A made-up key, release and web: nothing is
downloaded or started, and everything is written into a folder of the test's own."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import hashlib
import io
import json
import os
import ssl
import sys
import urllib.error
import urllib.request
from unittest import mock

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.dirname(HERE), os.path.join(HERE, "..", "..", "install"), os.path.join(HERE, "..", "..", "patcher")]
import cinder  # noqa: E402
import make_manifest  # noqa: E402
import newest  # noqa: E402
import sign_release  # noqa: E402
import updater  # noqa: E402
from test_release_signing import public_line  # noqa: E402

SEED, OTHER = b"a made-up key for these tests 01", b"another made-up key, also here 2"
TAG = f"{newest.RELEASES}/v0.33.0"
EXE = b"MZ the new installer" * 1000


class Web:
    """What GitHub has at one release's address."""

    def __init__(self, version="0.33.0", seed=SEED, tag=TAG, **entry):
        self.manifest = {"schema": 1, "name": "cinder", "version": version, "build": version + "+abc", "discord": {}, "files": [
            {"name": "cindercore-windows-x86_64.dll", "os": "windows", "arch": "x86_64", "role": "runtime", "size": 1, "sha256": "0" * 64,
             "url": f"{version}/cindercore-windows-x86_64.dll"},
            {"name": newest.INSTALLER, "os": "windows", "arch": "x86_64", "role": "gui-installer", "size": len(EXE),
             "sha256": hashlib.sha256(EXE).hexdigest(), "url": f"{version}/{newest.INSTALLER}", **entry}]}
        self.tag, self.asked = tag, []
        self.files = {newest.INSTALLER: EXE}
        self.sign(seed)

    def sign(self, seed, namespace=b"cinder-release-json"):
        data = json.dumps(self.manifest).encode()
        self.files["manifest.json"] = data
        self.files["manifest.json.sig"] = sign_release.signature(seed, data, namespace)

    def __call__(self, url):
        self.asked.append(url)
        base, _, name = url.rpartition("/")
        if base != self.tag or name not in self.files:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        if isinstance(self.files[name], Exception):
            raise self.files[name]
        return io.BytesIO(self.files[name]), url


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setattr(updater, "RELEASE_KEY", public_line(SEED))


def run(folder, web, shown="0.33.0", have=("0.32.2+abc", "0.32.1+def")):
    """(exit code, result.txt), as the old installer gets them."""
    with mock.patch.object(updater, "open_url", lambda url, timeout: web(url)):
        code = newest.main([str(folder), shown, *have])
    return code, (folder / "result.txt").read_text(encoding="utf-8")


def refused(folder, web, words, **more):
    code, text = run(folder, web, **more)
    assert code == 1 and words in text and "\n" not in text, text
    assert not (folder / newest.INSTALLER).exists() and not (folder / (newest.INSTALLER + ".part")).exists()


def test_a_signed_newer_release(tmp_path):
    web = Web()
    assert run(tmp_path, web) == (0, f"{hashlib.sha256(EXE).hexdigest()} {len(EXE)}")
    assert (tmp_path / newest.INSTALLER).read_bytes() == EXE and (tmp_path / "progress.txt").read_text() == "100"
    # the list's own address is the /dl tree's: the file is asked for by its name, from the same release
    assert web.asked == [f"{TAG}/manifest.json", f"{TAG}/manifest.json.sig", f"{TAG}/{newest.INSTALLER}"]


def test_the_list_of_make_manifest_is_understood(tmp_path):
    """The same list serves /dl and GitHub."""
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / newest.INSTALLER).write_bytes(EXE)
    web, out = Web(), tmp_path / "out"
    web.manifest = make_manifest.make(str(dist), str(out), os.path.join(make_manifest.HERE, "compat.json"), version="0.33.0")
    web.files["manifest.json"] = (out / "manifest.json").read_bytes()
    web.files["manifest.json.sig"] = sign_release.signature(SEED, web.files["manifest.json"], b"cinder-release-json")
    assert run(tmp_path, web)[0] == 0
    # and the first lines of manifest.txt are what newest.h reads the version from
    assert (out / "manifest.txt").read_bytes().startswith(b"cinder\t1\nversion\t0.33.0\n")


def test_only_a_good_signature(tmp_path):
    web = Web()
    del web.files["manifest.json.sig"]
    refused(tmp_path, web, "error 404")
    refused(tmp_path, Web(seed=OTHER), "made with another key")
    web = Web()
    web.files["manifest.json"] = web.files["manifest.json"].replace(b"0.33.0+abc", b"0.33.0+abd")
    refused(tmp_path, web, "not made for this manifest")
    web = Web()
    web.sign(SEED, b"cinder-release-text")
    refused(tmp_path, web, "made for something else")
    web = Web()
    web.files["manifest.json.sig"] = b"nothing"
    refused(tmp_path, web, "signature")
    for web in (Web(), Web(seed=OTHER)):
        assert not any(newest.INSTALLER in u for u in web.asked)


def test_never_an_unsigned_list(tmp_path, monkeypatch):
    """The updater takes a local one for tests. Nothing of that here, and nothing at all without a key."""
    monkeypatch.setenv("CINDER_ALLOW_LOCAL", "1")
    web = Web()
    del web.files["manifest.json.sig"]
    refused(tmp_path, web, "error 404")
    monkeypatch.setattr(updater, "RELEASE_KEY", "")
    web = Web()
    refused(tmp_path, web, "no key")
    assert web.asked == []


def test_the_signed_version_counts(tmp_path):
    """The one on the button came from a list that nobody had checked."""
    for signed in ("0.31.0", "0.34.0", "0.33.0+abc"):
        web = Web(version=signed)
        refused(tmp_path, web, "for another version")
        assert not any(newest.INSTALLER in u for u in web.asked)


def test_never_a_lower_version(tmp_path):
    for have in (("0.33.0+abc",), ("0.33.0", "0.32.0"), ("0.34.0+abc", "0.32.0+abc"), ("0.32.0+abc", "0.33.1+def"), ("0.32.0", "1.0.0"), ("dev",), ("0.32.0", "")):
        web = Web()
        refused(tmp_path, web, "Cinder", have=have)
        assert web.asked == []
    assert run(tmp_path, Web(), have=("0.9.0", "0.9.1-test"))[0] == 0     # as numbers


def test_the_installed_version_again_repairs_it(tmp_path):
    """An update leaves the older installer in Cinder\\app, and that one is what a user has then."""
    assert run(tmp_path, Web(), have=("0.32.0+abc", "0.33.0+def"))[0] == 0


@pytest.mark.parametrize("shown", ["", "1", "0.33", "0.33.0 ", "0.33.0\n", "0.33.0+abc", "00.33.0", "0.33.00", "../../x", "0.33.0/../..", "0.33.\u0663",
                                   "0.33.1000000", "0.33.0?x", "v0.33.0"])
def test_only_a_plain_version_goes_into_an_address(tmp_path, shown):
    web = Web()
    refused(tmp_path, web, "not a version", shown=shown)
    assert web.asked == []


def test_size_and_checksum(tmp_path):
    for data, words in ((EXE[:-1], "bytes"), (EXE + b"x", "more than"), (b"X" + EXE[1:], "SHA-256")):
        web = Web()
        web.files[newest.INSTALLER] = data
        refused(tmp_path, web, words)


@pytest.mark.parametrize("entry", [{"size": 0}, {"size": -1}, {"size": True}, {"size": "20"}, {"size": newest.MAX_SIZE + 1}, {"sha256": "abc"},
                                   {"sha256": None}, {"role": "app"}, {"os": "linux"}, {"name": "x.exe"}, {"name": "../" + newest.INSTALLER}])
def test_a_list_that_is_wrong_about_the_installer(tmp_path, entry):
    web = Web(**entry)
    refused(tmp_path, web, "release")
    assert not any(newest.INSTALLER in u for u in web.asked)


def test_two_entries_for_the_installer(tmp_path):
    web = Web()
    web.manifest["files"].append(dict(web.manifest["files"][1], sha256="1" * 64))
    web.sign(SEED)
    refused(tmp_path, web, "no installer")


def test_no_internet_or_no_release(tmp_path):
    for error, words in ((urllib.error.URLError("getaddrinfo failed"), "could not be reached"), (TimeoutError("timed out"), "could not be reached"),
                         (ConnectionResetError(), "could not be reached"), (urllib.error.URLError(ssl.SSLCertVerificationError("no")), "real one")):
        web = Web()
        web.files["manifest.json"] = error
        refused(tmp_path, web, words)
    refused(tmp_path, Web(tag="https://example.test/none"), "error 404")


def test_a_redirect_to_http_is_refused(tmp_path):
    """newest.py asks through updater.open_url. Its rule for redirects, with GitHub's addresses."""
    h = updater._HttpsOnly(f"{TAG}/manifest.json")
    with pytest.raises(urllib.error.URLError, match="not https"):
        h.redirect_request(urllib.request.Request(f"{TAG}/manifest.json"), None, 302, "", {}, "http://example.test/manifest.json")


def test_the_command(tmp_path):
    """It starts nothing, logs nothing and shows nothing, whatever it is given."""
    with mock.patch.object(cinder, "launch") as launch, mock.patch.object(cinder, "setup_logging") as logs, \
            mock.patch.object(newest, "fetch", side_effect=RuntimeError("odd")) as fetch:
        for args in ([], ["x"], [str(tmp_path), "0.33.0"], ["relative", "0.33.0", "0.32.0"], [str(tmp_path / "none"), "0.33.0", "0.32.0"]):
            assert cinder.main(["--fetch-installer", *args]) == 2
        fetch.assert_not_called()
        assert cinder.main(["--fetch-installer", str(tmp_path), "0.33.0", "0.32.0"]) == 1
    assert (tmp_path / "result.txt").read_text() == "odd"
    launch.assert_not_called()
    logs.assert_not_called()


def test_the_names_are_the_same_on_both_sides():
    source = open(os.path.join(HERE, "..", "..", "installer", "newest.h"), encoding="utf-8").read()
    assert f'kInstaller[] = L"{newest.INSTALLER}"' in source
    assert newest.RELEASES.partition("/releases/")[0] == "https://github.com" + "/cindermod/cinder" and "/cindermod/cinder/releases/latest/" in source
