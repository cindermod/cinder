"""The cinder-setup packages: the .deb, the .rpm and the AUR's files (install/linux-pkg). Run from the repo root:

    python3 -m pytest -q install/tests/test_packages.py

What can be read here is read here; install/tests/check_packages.sh lets dpkg, rpm and pacman install them.
"""
import gzip, hashlib, io, os, shutil, struct, subprocess, sys, tarfile

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(REPO, "tools"))
import testguard  # noqa: E402

testguard.start_alone()   # before the code under test works out its paths
sys.path[:0] = [os.path.join(REPO, "install", "linux-pkg"), os.path.join(REPO, "runtime", "tools")]
import make_aur, make_deb, make_rpm, setup_package  # noqa: E402

VERSION, WHEN = "0.9.0", 1_700_000_000


def ar_members(data):
    assert data[:8] == b"!<arch>\n"
    out, i = {}, 8
    while i < len(data):
        name, when, size = data[i:i + 16].decode().strip(), int(data[i + 16:i + 28]), int(data[i + 48:i + 58])
        assert when == WHEN
        out[name] = data[i + 60:i + 60 + size]
        i += 60 + size + size % 2
    return out


def read(tar, member):
    f = tar.extractfile(member)
    assert f, member
    return f.read()


def deb_files(path):
    """({name: value} of the control file, {path: (mode, bytes)})."""
    with open(path, "rb") as f:
        members = ar_members(f.read())
    assert list(members) == ["debian-binary", "control.tar.gz", "data.tar.gz"]
    with tarfile.open(fileobj=io.BytesIO(members["control.tar.gz"])) as t:
        control = read(t, "./control").decode()
    with tarfile.open(fileobj=io.BytesIO(members["data.tar.gz"])) as t:
        assert {(m.uname, m.uid, m.mtime) for m in t} == {("root", 0, WHEN)}
        files = {m.name[2:]: (m.mode, read(t, m)) for m in t if m.isfile()}
    return dict(ln.split(": ", 1) for ln in control.splitlines() if not ln.startswith(" ")), files


def rpm_header(data):
    """({tag: value}, its length) of the header at the start of data."""
    assert data[:4] == b"\x8e\xad\xe8\x01"
    count, size = struct.unpack(">II", data[8:16])
    store, tags = data[16 + 16 * count:16 + 16 * count + size], {}
    for i in range(count):
        tag, kind, at, n = struct.unpack(">IIII", data[16 + 16 * i:32 + 16 * i])
        if kind in (6, 8, 9):
            values = [v.decode() for v in store[at:].split(b"\0")[:n]]
            tags[tag] = values if kind == 8 else values[0]
        elif kind == 7:
            tags[tag] = store[at:at + n]
        else:
            step, code = {3: (2, "H"), 4: (4, "I")}[kind]
            assert at % step == 0
            tags[tag] = list(struct.unpack(f">{n}{code}", store[at:at + step * n]))
    return tags, 16 + 16 * count + size


def rpm_files(path):
    """(the header's tags, {path: (mode, bytes)}), with the checksums compared."""
    with open(path, "rb") as f:
        data = f.read()
    assert data[:4] == b"\xed\xab\xee\xdb"
    signature, n = rpm_header(data[96:])
    rest = data[96 + n + -n % 8:]
    tags, n = rpm_header(rest)
    payload = rest[n:]
    assert signature[273] == hashlib.sha256(rest[:n]).hexdigest() and tags[5092] == [hashlib.sha256(payload).hexdigest()]
    cpio, files, i = gzip.decompress(payload), {}, 0
    while True:
        fields = [int(cpio[i + 6 + 8 * k:i + 14 + 8 * k], 16) for k in range(13)]
        name = cpio[i + 110:i + 110 + fields[11] - 1].decode()
        start = i + 110 + fields[11]
        start += -start % 4
        if name == "TRAILER!!!":
            break
        if fields[1] & 0o100000:
            files[name[2:]] = (fields[1] & 0o7777, cpio[start:start + fields[6]])
        i = start + fields[6]
        i += -i % 4
    return tags, files


def test_the_packages_hold_the_same_files(tmp_path):
    _, deb = deb_files(make_deb.build(VERSION, tmp_path, WHEN))
    tags, rpm = rpm_files(make_rpm.build(VERSION, tmp_path, WHEN))
    listed = [tags[1118][d] + n for d, n in zip(tags[1116], tags[1117])]
    assert set(rpm) == {p[1:] for p, mode in zip(listed, tags[1030]) if mode & 0o100000}
    for (mode, data), size, digest in [(rpm[p[1:]], s, d) for p, s, d in zip(listed, tags[1028], tags[1035]) if d]:
        assert (len(data), hashlib.sha256(data).hexdigest()) == (size, digest)
    doc, licenses = "usr/share/doc/cinder-setup/", "usr/share/licenses/cinder-setup/"
    for name in ("copyright", "changelog.gz"):
        assert doc + name in deb
        del deb[doc + name]
    assert {p.replace(doc, licenses): f for p, f in deb.items()} == rpm
    assert rpm["usr/bin/cinder-setup"][0] == 0o755 and b"@VERSION@" not in rpm["usr/bin/cinder-setup"][1]
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        with open(os.path.join(REPO, name), "rb") as f:
            assert rpm[licenses + name][1] == f.read(), name
    assert "usr/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg" in rpm


def test_what_the_packages_say(tmp_path):
    control, files = deb_files(make_deb.build(VERSION, tmp_path, WHEN))
    tags, _ = rpm_files(make_rpm.build(VERSION, tmp_path, WHEN))
    assert control["Homepage"] == tags[1020] == "https://cinder.inimi.dev"
    assert (control["Version"], control["Architecture"], tags[1001], tags[1022]) == (VERSION, "all", VERSION, "noarch")
    assert "libnotify-bin" in control["Recommends"] and "tar" not in control["Depends"].split(", ")   # tar is essential
    assert "/usr/bin/notify-send" in tags[5046] and "zenity" in tags[1049]
    assert b"\nLicense: GPL-3.0-or-later\n" in files["usr/share/doc/cinder-setup/copyright"][1]
    changelog = gzip.decompress(files["usr/share/doc/cinder-setup/changelog.gz"][1]).decode()
    assert changelog.startswith(f"cinder-setup ({VERSION}) ") and changelog.endswith(" 2023 22:13:20 -0000\n")


def test_the_glibc_the_packages_want_is_the_builds_floor(tmp_path):
    import check_linux_abi
    floor = ".".join(map(str, check_linux_abi.FLOOR["GLIBC"]))
    assert setup_package.GLIBC == floor
    assert f"libc6 (>= {floor})" in make_deb.DEPENDS and f"glibc>={floor}" in make_aur.DEPENDS
    assert (f"libc.so.6(GLIBC_{floor})(64bit)", 0, "") in make_rpm.REQUIRES


@pytest.mark.parametrize("make", [make_deb, make_rpm])
def test_the_same_inputs_give_the_same_package(make, tmp_path):
    def read(folder, when):
        with open(make.build(VERSION, tmp_path / folder, when), "rb") as f:
            return f.read()
    assert read("a", WHEN) == read("b", WHEN) != read("c", WHEN + 60)


@pytest.mark.parametrize("make", [make_deb, make_rpm])
def test_a_version_no_package_takes_is_refused(make, tmp_path):
    for bad in ("1.0-rc1", "v1.0", "1.0\n", ""):
        with pytest.raises(SystemExit):
            make.build(bad, tmp_path)
    assert not os.listdir(tmp_path)


def test_the_aur_files_are_about_this_deb(tmp_path):
    deb = make_deb.build(VERSION, tmp_path, WHEN)
    make_aur.write(VERSION, deb, tmp_path / "aur")
    with open(deb, "rb") as f:
        sha256 = hashlib.sha256(f.read()).hexdigest()
    pkgbuild, srcinfo = ((tmp_path / "aur" / n).read_text() for n in ("PKGBUILD", ".SRCINFO"))
    assert f"sha256sums=('{sha256}')" in pkgbuild and f"\tsha256sums = {sha256}\n" in srcinfo
    assert f"\tsource = https://cinder.inimi.dev/dl/{os.path.basename(deb)}\n" in srcinfo
    # the shell reads the same values out of the PKGBUILD that .SRCINFO has
    script = ('. "$1"; printf "%s\\n" "pkgdesc = $pkgdesc" "pkgver = $pkgver" "url = $url" "source = $source"; '
              'printf "depends = %s\\n" "${depends[@]}"; printf "optdepends = %s\\n" "${optdepends[@]}"')
    if shutil.which("bash"):
        r = subprocess.run(["bash", "-c", script, "bash", str(tmp_path / "aur" / "PKGBUILD")], capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        for line in r.stdout.splitlines():
            assert f"\t{line}\n" in srcinfo, line
