"""install/dl_page.py: the pages at /dl/ and /dl/linux/ say what the manifest says, and nothing else."""
import json, os, re, subprocess, sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO, "install"))
import dl_page  # noqa: E402
import make_manifest  # noqa: E402

WINDOWS = ("cinder-windows-x86_64.zip", "cindercore-windows-x86_64.dll")
GUI = "CinderInstaller-windows-x86_64.exe"
LINUX = "cinder-linux-x86_64.tar.gz"


def release(root, version="1.2.10", names=WINDOWS + (GUI,), day="2027-01-05", older=None):
    dist, out = os.path.join(root, f"dist-{version}"), os.path.join(root, f"dl-{version}")
    os.makedirs(dist)
    for n in names:
        with open(os.path.join(dist, n), "wb") as f:
            f.write(f"{n} {version}".encode())
    make_manifest.make(dist, out, os.path.join(REPO, "install", "compat.json"), version=version,
                       build=version + "+abc", now=day + "T10:00:00Z", older=older)
    return out


def read(tree, name="index.html"):
    with open(os.path.join(tree, name), encoding="utf-8") as f:
        return f.read()


def write(path, data):
    with open(path, "wb") as f:
        f.write(data)


def section(text, title):
    return re.search(rf"<section><h2>{title}.*?</section>", text, re.S)[0]


def change(tree, edit):
    path = os.path.join(tree, "manifest.json")
    m = json.loads(read(tree, "manifest.json"))
    edit(m)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(m, f)


def test_page_shows_the_release(tmp_path):
    out = release(str(tmp_path))
    text, m = read(out), json.loads(read(out, "manifest.json"))
    assert "<strong>Version 1.2.10</strong>, 5 January 2027" in text
    win = section(text, "Windows")
    for f in m["files"]:
        if f["name"] != "install.sh":
            assert f'href="{f["url"]}"' in win and f["sha256"] in win, f["name"]
    assert win.index(GUI) < win.index("cinder-windows-x86_64.zip")      # what people download comes first
    assert "irm https://cinder.inimi.dev/dl/install.ps1 | iex" in win
    pin = m["discord"]["windows-x86_64"]["pin"]
    assert pin in win and "needs a patch map for it" in win
    assert "Not available yet." in section(text, "macOS") and "<code>" not in section(text, "macOS")
    linux = section(text, "Linux")
    assert 'href="/dl/linux/"' in linux and "<code>" not in linux and "Not available" not in linux
    assert "Older versions" not in text and "<script" not in text
    for link in re.findall(r'href="([^"/][^":]*)"', text):              # every file it links is there
        assert link in dl_page.SIGNATURES or os.path.isfile(os.path.join(out, link)), link


def test_page_without_the_window_installer(tmp_path):
    out = release(str(tmp_path), names=WINDOWS)
    assert GUI not in read(out) and "install.ps1 | iex" in section(read(out), "Windows")


@pytest.mark.parametrize("names", [WINDOWS[:1], WINDOWS[1:], (GUI,), WINDOWS[:1] + (GUI,)])
def test_no_command_without_its_files(tmp_path, names):
    """install.ps1 stops without the app or the runtime. The installer with a window has both in it."""
    part = section(read(release(str(tmp_path), names=names)), "Windows")
    assert "install.ps1" not in part and "<pre>" not in part
    assert re.findall(r'href="([^"]*)"', part) == ([f"1.2.10/{GUI}"] if GUI in names else [])
    assert ("Not available yet." in part) == (GUI not in names)


def test_linux_has_a_page_of_its_own(tmp_path):
    text = read(release(str(tmp_path), names=(LINUX,)))
    linux = section(text, "Linux")
    assert "curl -fsSL https://cinder.inimi.dev/dl/linux/install.sh | sh" in linux and LINUX in linux
    assert linux.count('href="cinder-setup_1.2.10_all.deb"') == 1 and "Installer for Debian and Ubuntu" in linux
    assert "Download Cinder for Linux</h1>" in text and "Windows" not in text and "macOS" not in text and "Get-FileHash" not in text


def test_every_part_knows_the_same_two_addresses():
    """install.sh, the Linux launcher and its updater each have the address: they can't read it from here."""
    def of(*path):
        with open(os.path.join(REPO, *path), encoding="utf-8") as f:
            return f.read()
    assert (dl_page.BASE, dl_page.LINUX_BASE) == ("https://cinder.inimi.dev/dl", "https://cinder.inimi.dev/dl/linux")
    assert re.findall(r'^DEFAULT_BASE = "(.*?)"', of("launcher", "updater.py"), re.M) == [dl_page.BASE]
    assert re.findall(r"^\$CinderDefaultBase = '(.*?)'", of("install", "install.ps1"), re.M) == [dl_page.BASE]
    assert re.findall(r'^RELEASES = "(.*?)"', of("patcher", "linux.py"), re.M) == [dl_page.LINUX_BASE]


@pytest.mark.skipif(sys.platform == "win32", reason="install.sh is for Linux and macOS")
def test_the_installer_takes_its_systems_address():
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        top = f.read().partition("\nmain() {")[0]
    for system, base in (("Linux", dl_page.LINUX_BASE), ("Darwin", dl_page.BASE)):
        for given, want in (("", base), ("https://example.test/x", "https://example.test/x")):
            script = f"uname() {{ echo {system}; }}\n{top}\necho $CINDER_BASE_URL"
            r = subprocess.run(["sh", "-c", script], env={**os.environ, "CINDER_BASE_URL": given}, capture_output=True, text=True)
            assert r.stdout == want + "\n", r


def test_signed_release(tmp_path):
    """The page links the signatures before they are there, so that signing changes nothing else."""
    out = release(str(tmp_path))
    script = os.path.join(out, "install.sh")

    def renew():                                                         # the page after a change of install.sh
        change(out, lambda m: [f.update(size=os.path.getsize(script), sha256=dl_page.sha256_file(script))
                               for f in m["files"] if f["name"] == "install.sh"])
        dl_page.main([out])
    text = re.sub(r"^release_key=.*\n", "", read(out, "install.sh"), flags=re.M)
    with open(script, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    renew()
    assert ".sig" not in read(out)
    with open(script, "a", encoding="utf-8", newline="\n") as f:
        f.write("release_key='ssh-ed25519 AAAA'\n")
    renew()
    page, sums = read(out), read(out, "SHA256SUMS")
    assert 'href="manifest.json.sig"' in page and 'href="manifest.txt.sig"' in page
    for name in dl_page.SIGNATURES:
        with open(os.path.join(out, name), "w") as f:
            f.write("signature")
    with pytest.raises(SystemExit, match="signed already"):
        dl_page.main([out])
    assert (read(out), read(out, "SHA256SUMS")) == (page, sums)
    dl_page.write_sums(out)
    assert read(out, "SHA256SUMS") == sums                               # it doesn't list them


@pytest.mark.parametrize("break_it,says", [
    (lambda p: os.remove(p), "is missing"),
    (lambda p: os.truncate(p, 5), "is not the file"),
    (lambda p: write(p, b"x" * os.path.getsize(p)), "is not the file"),
])
def test_a_broken_file_is_refused(tmp_path, break_it, says):
    """A new page, and new sums, over a file that is missing, cut off or another one of the same size."""
    out = release(str(tmp_path))
    before = read(out), read(out, "SHA256SUMS")
    break_it(os.path.join(out, "1.2.10", WINDOWS[0]))
    with pytest.raises(SystemExit, match=says):
        dl_page.main([out])
    assert (read(out), read(out, "SHA256SUMS")) == before


def test_older_versions(tmp_path):
    root = str(tmp_path)
    online = release(root, "1.2.9", day="2026-12-30")
    os.rename(os.path.join(release(root, "1.2.2", day="2026-12-24"), "1.2.2"), os.path.join(online, "1.2.2"))
    os.makedirs(os.path.join(online, "1.2.11"))                          # no manifest: not listed
    new = release(root)
    before = read(new, "manifest.json")
    r = subprocess.run([sys.executable, os.path.join(REPO, "install", "dl_page.py"), new, "--older", online],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    text = read(new)
    old = section(text, "Older versions")
    assert re.findall(r"<summary>Cinder ([\d.]+), ([^<]+)<", old) == [("1.2.9", "30 December 2026"), ("1.2.2", "24 December 2026")]
    assert 'href="1.2.9/cinder-windows-x86_64.zip"' in old and "install.ps1" not in old
    assert read(new, "manifest.json") == before
    again = release(str(tmp_path / "again"), older=online)               # the same in one go, byte by byte
    assert read(again, "SHA256SUMS") == read(new, "SHA256SUMS") and read(again) == text


def test_older_versions_of_the_other_kind_stop_it(tmp_path):
    """Their files are at the other address, so every link would lead nowhere."""
    root = str(tmp_path)
    mixed = release(root, "1.2.9", names=(LINUX,))
    os.rename(os.path.join(release(root, "1.2.2"), "1.2.2"), os.path.join(mixed, "1.2.2"))      # (copied over the other one)
    with pytest.raises(ValueError, match=r"1\.2\.2.*Windows and macOS, and this one is for Linux"):
        release(root, names=(LINUX,), older=mixed)
    with pytest.raises(ValueError, match=r"1\.2\.9.*for Linux, and this one is for Windows and macOS"):
        release(str(tmp_path / "windows"), older=mixed)


def test_no_folder_with_older_versions(tmp_path):
    with pytest.raises(ValueError, match="there is no such folder.*leave out --older"):
        release(str(tmp_path), older=str(tmp_path / "online"))


def test_sums_cover_the_page(tmp_path):
    out = release(str(tmp_path))
    listed = dict(reversed(line.split("  ")) for line in read(out, "SHA256SUMS").splitlines())
    there = {os.path.relpath(os.path.join(d, n), out).replace(os.sep, "/") for d, _, names in os.walk(out) for n in names}
    assert set(listed) == there - {"SHA256SUMS"} and "index.html" in listed
    for name, digest in listed.items():
        assert dl_page.sha256_file(os.path.join(out, name)) == digest, name


def test_flat_release_has_no_page(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / WINDOWS[0]).write_bytes(b"x")
    out = str(tmp_path / "flat")
    make_manifest.make(str(dist), out, os.path.join(REPO, "install", "compat.json"), version="1.2.3", flat=True)
    assert not os.path.exists(os.path.join(out, "index.html")) and os.path.isfile(os.path.join(out, "SHA256SUMS"))


def test_before_the_first_linux_release(tmp_path):
    out = str(tmp_path / "none")
    assert dl_page.main(["--none", out]) == 0
    assert "No download for Linux yet" in read(out) and 'href="/dl/"' in read(out) and sorted(os.listdir(out)) == ["SHA256SUMS", "index.html"]
    with pytest.raises(SystemExit, match="is not empty"):                # never over a real tree
        dl_page.main(["--none", out])


@pytest.mark.parametrize("edit", [
    lambda m: m.update(version="1.2"),
    lambda m: m.update(version='1.2.3"><script>'),
    lambda m: m.update(released="yesterday"),
    lambda m: m["files"][0].update(url="https://example.com/x"),
    lambda m: m["files"][0].update(url="../x", name="../x"),
    lambda m: m["files"][0].update(name="<b>", url="<b>"),
    lambda m: m["files"][0].update(sha256="0"),
    lambda m: m["files"][0].update(size="<b>"),
    lambda m: m.pop("files"),
])
def test_bad_manifest_is_refused(tmp_path, edit):
    out = release(str(tmp_path))
    page = read(out)
    change(out, edit)
    with pytest.raises(SystemExit, match="download page"):
        dl_page.main([out])
    assert read(out) == page
