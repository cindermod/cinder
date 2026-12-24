"""Tests for tools/release.py: python -m pytest tools/test_release.py (or python tools/test_release.py)

Fake assets (shaped like install/tests/make_fixtures.py's), a real run of release.py --dry-run
--dl-out, and --draft against a fake GitHub on 127.0.0.1. No network, no token needed."""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import base64, contextlib, filecmp, gzip, hashlib, http.server, io, json, os, re, shutil, struct, subprocess, sys, tarfile
import plistlib, tempfile, threading, types, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(REPO, "install", "tests"))
import installer_runtime  # noqa: E402
import release  # noqa: E402
import make_manifest  # noqa: E402  (release.py put install/ on the path)
import make_fixtures  # noqa: E402

TOKEN = "ghp_TESTTOKEN_must_never_be_printed"
MAC = "CinderInstaller-macos-arm64.zip"
NAMES = ["cinder-windows-x86_64.zip", "cindercore-windows-x86_64.dll", "CinderInstaller-windows-x86_64.exe",
         "cinder-linux-x86_64.tar.gz", "libcinder-linux-x86_64.debug.gz", MAC]
VERSION, BUILD, RELEASED = "0.9.0", "0.9.0+fake", "2026-12-18T00:00:00Z"
PACKAGES = [f"cinder-setup_{VERSION}_all.deb", f"cinder-setup-{VERSION}-1.noarch.rpm"]   # made with a Linux build
ASSETS = NAMES + PACKAGES + ["install.sh", "SHA256SUMS"]
HEAD = subprocess.run(["git", "-C", REPO, "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
BUILT = f"{VERSION}+{HEAD[:7]}"   # what the fake assets say they are: this release, this commit


def linux_elf(template=make_fixtures.ELF_X64, *, library=False, machine=62, interp=False, needed=False,
              versions=b"GLIBC_2.35\0GLIBCXX_3.4.30\0CXXABI_1.3.13"):
    """Inert ELF64 fixture. Keep any build marker after the fixture's header."""
    data = bytearray(template[:64])
    dynamic = library or needed
    count = 1 + dynamic + interp
    struct.pack_into("<HHI", data, 16, 3 if dynamic else 2, machine, 1)
    struct.pack_into("<Q", data, 32, 64)
    struct.pack_into("<HHH", data, 52, 64, 56, count)
    data += bytes(56)  # executable PT_LOAD, filled after the final size is known
    base = 0x400000
    if dynamic:
        offset = 64 + count * 56
        strings = b"\0" + versions + b"\0"
        table = struct.pack("<QQQQQQ", 5, base + offset + 48, 10, len(strings), int(needed), 0)
        data += struct.pack("<IIQQQQQQ", 2, 4, offset, base + offset, 0, len(table), len(table), 8)
    if interp:
        data += struct.pack("<IIQQQQQQ", 3, 4, 0, 0, 0, 1, 1, 1)
    if dynamic:
        data += table + strings
    data += template[len(make_fixtures.ELF_X64):]
    struct.pack_into("<IIQQQQQQ", data, 64, 1, 5, 0, base, 0, len(data), len(data), 4096)
    return bytes(data)


def with_sections(data, build=b"\1" * 20, **more):
    """An ELF fixture with a build id and these sections (their names without the dot) behind it."""
    names, heads, data = b"\0", [bytes(64)], bytearray(data)
    note = struct.pack("<III", 4, len(build), 3) + b"GNU\0" + build
    for name, body in (("note.gnu.build-id", note), *more.items(), ("shstrtab", None)):
        at = len(names)
        names += b"." + name.encode() + b"\0"
        body = names if body is None else body
        heads.append(struct.pack("<IIQQQQIIQQ", at, 1, 0, 0, len(data), len(body), 0, 0, 1, 0))
        data += body
    struct.pack_into("<Q", data, 40, len(data))
    struct.pack_into("<HHH", data, 58, 64, len(heads), len(heads) - 1)
    return bytes(data) + b"".join(heads)


def linux_extras():
    """What make_manifest.py --collect puts into the bundle, by its own list."""
    files = {name: b"fixture\n" for _, name in make_manifest.linux_bundle_files() if name != "patcher/linux.py"}
    return {**files, "cinder-scan": linux_elf()}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fake_pe(rcdata2, payload=None, stamp=None):
    """Minimal PE32+ with the installer's RT_RCDATA entries."""
    items = [(i, data) for i, data in enumerate((payload, rcdata2, stamp), 1) if data is not None]
    rsrc = bytearray(0x28 + 48 * len(items))
    struct.pack_into("<HH", rsrc, 12, 0, 1)
    struct.pack_into("<II", rsrc, 16, 10, 0x80000018)
    struct.pack_into("<HH", rsrc, 0x18 + 12, 0, len(items))
    for j, (rid, data) in enumerate(items):
        lang = 0x28 + 8 * len(items) + 40 * j
        struct.pack_into("<II", rsrc, 0x28 + 8 * j, rid, 0x80000000 | lang)
        struct.pack_into("<HHII", rsrc, lang + 12, 0, 1, 0x409, lang + 24)
        struct.pack_into("<II", rsrc, lang + 24, 0x1000 + len(rsrc), len(data))
        rsrc += data
    head = bytearray(0x200)
    head[:2] = b"MZ"
    struct.pack_into("<I", head, 0x3C, 0x40)
    head[0x40:0x44] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", head, 0x44, 0x8664, 1, 0, 0, 0, 240, 0x22)
    struct.pack_into("<H", head, 0x58, 0x20B)                       # PE32+ optional header
    struct.pack_into("<II", head, 0x58 + 112 + 16, 0x1000, len(rsrc))   # data directory 2: resources
    sec = 0x58 + 240
    head[sec:sec + 8] = b".rsrc\0\0\0"
    struct.pack_into("<IIII", head, sec + 8, len(rsrc), 0x1000, len(rsrc), 0x200)
    return bytes(head + rsrc)


QJS = release.submodule_quickjs() or "6ec23107805f2bec02cd06d70eceee037c6095b9"


def qjs_mark(commit):
    return b"" if commit is None else b"\0CINDER-QUICKJS-COMMIT:" + commit.encode() + b"\0"


def installer_fixture(commit):
    # A launcher containing another mark must not be mistaken for the runtime.
    raw = bytearray(b"CNDRPAK1")
    for name, data in [(b"Cinder.exe", qjs_mark(QJS)), (b"cindercore.dll", b"MZ" + qjs_mark(commit))]:
        raw += struct.pack("<I", len(name)) + name + struct.pack("<Q", len(data)) + data
    raw += bytes(4)
    if os.name == "nt":
        import runpy
        compressed = runpy.run_path(os.path.join(REPO, "installer", "build.py"))["lzms"](bytes(raw))
    else:
        compressed = b"fixture" + hashlib.sha256(raw).digest()
    payload = b"CNDRLZMS" + struct.pack("<Q", len(raw)) + compressed
    return bytes(raw), payload, hashlib.sha256(payload).digest() + qjs_mark(commit).strip(b"\0")


def test_runtime_stamp_reads_the_real_packer_output(tmp_path):
    import runpy
    pack = runpy.run_path(os.path.join(REPO, "installer", "build.py"))["pack"]
    app = tmp_path / "app"
    app.mkdir()
    (app / "Cinder.exe").write_bytes(qjs_mark(QJS))
    dll = qjs_mark("deadbeef" * 5)
    (app / "cindercore.dll").write_bytes(dll)
    archive = tmp_path / "payload.bin"
    assert pack(app, archive) == 2
    raw = archive.read_bytes()
    assert installer_runtime.packed_dll(raw) == dll
    assert installer_runtime.runtime_stamp(raw, b"compressed")[32:] == dll.strip(b"\0")
    for broken in (raw[:-1], raw + b"x", raw.replace(b"cindercore.dll", b"cindercore.tmp"), raw[:-4] + raw[8:]):
        try:
            installer_runtime.packed_dll(broken)
        except (ValueError, struct.error):
            continue
        raise AssertionError("incorrectly accepted an incomplete or ambiguous installer archive")


def test_installer_runtime_is_checked_separately(tmp_path):
    dist, _ = fake_dist(str(tmp_path))
    assets = {name: os.path.join(dist, name) for name in NAMES}
    name = "CinderInstaller-windows-x86_64.exe"
    raw, payload, stamp = installer_fixture("deadbeef" * 5)
    assert installer_runtime.runtime_stamp(raw, payload) == stamp
    assert installer_runtime.packed_dll(raw) == b"MZ" + qjs_mark("deadbeef" * 5)
    with open(assets[name], "wb") as f:
        f.write(fake_pe(BUILT.encode(), payload, stamp))
    w = release.quickjs_warnings(assets, QJS)
    assert len(w) == 1 and name in w[0] and "deadbeefdead" in w[0], w
    for broken in (fake_pe(BUILT.encode()), fake_pe(BUILT.encode(), payload, stamp[:-1]),
                   fake_pe(BUILT.encode(), payload[:-1], stamp), b"MZ"):
        with open(assets[name], "wb") as f:
            f.write(broken)
        assert release.quickjs_warnings(assets, QJS)


def fake_dist(root, names=NAMES, built=None, qjs=QJS):
    """Release assets like make_fixtures.py writes them (smaller, no Phoenix packages), each saying
    it is `built` (default: this release from this commit), the runtimes built with QuickJS `qjs`
    (default: the submodule's commit; None: no QuickJS commit at all)."""
    built = BUILT if built is None else built
    dist = os.path.join(root, "dist")
    os.makedirs(dist, exist_ok=True)
    for name in names:
        buf = io.BytesIO()
        if name == "cinder-windows-x86_64.zip":
            with zipfile.ZipFile(buf, "w") as z:
                z.writestr("Cinder.exe", b"MZ fake Cinder launcher")
                z.writestr("_internal/base_library.zip", b"fake")
                z.writestr("VERSION", built + "\n")
        elif name == "cinder-linux-x86_64.tar.gz":
            with tarfile.open(fileobj=buf, mode="w:gz") as t:
                for n, data in (("libcinder.so", make_fixtures.ELF_X64 + qjs_mark(qjs)), ("patcher/linux.py", b"# fake\n"),
                                ("VERSION", f"{built}\n".encode())):
                    if n == "libcinder.so":
                        data = with_sections(linux_elf(data, library=True))
                    info = tarfile.TarInfo(n)
                    info.size = len(data)
                    t.addfile(info, io.BytesIO(data))
                for n, data in linux_extras().items():
                    info = tarfile.TarInfo(n)
                    info.size = len(data)
                    info.mode = 0o755 if n == "cinder-scan" else 0o644
                    t.addfile(info, io.BytesIO(data))
        elif name == "libcinder-linux-x86_64.debug.gz":
            buf.write(gzip.compress(with_sections(linux_elf(library=True), debug_info=b"lines")))
        elif name == "CinderInstaller-macos-arm64.zip":
            mac_zip(buf, mac_files(built, qjs_mark(qjs)))
        elif name == "CinderInstaller-windows-x86_64.exe":
            _, payload, stamp = installer_fixture(qjs)
            buf.write(fake_pe(built.encode(), payload, stamp))
        else:
            buf.write(b"MZ fake " + name.encode() + (qjs_mark(qjs) if name.startswith("cindercore-") else b""))
        with open(os.path.join(dist, name), "wb") as f:
            f.write(buf.getvalue())
    compat = os.path.join(root, "compat.json")
    with open(compat, "w") as f:
        json.dump({"_doc": ["test"], "windows-x86_64": {"unlisted": "try", "builds": {
            "2.0.101652": {"status": "partial", "cinder": "0.8.0", "gate": False}}}}, f)
    return dist, compat


def run_release(*args, token=None):
    env = {k: v for k, v in os.environ.items() if k not in ("GITHUB_TOKEN", "CINDER_VERSION", "CINDER_BUILD_HASH")}
    if token:
        env["GITHUB_TOKEN"] = token
    return subprocess.run([sys.executable, os.path.join(HERE, "release.py"), *args],
                          capture_output=True, text=True, env=env, timeout=300)


def test_linux_elf_boundaries():
    # Version-like text outside .dynstr and a QuickJS marker are inert.
    mark = b"\0CINDER-QUICKJS-COMMIT:" + b"a" * 40 + b"\0GLIBC_9.99\0"
    lib = linux_elf(make_fixtures.ELF_X64 + mark, library=True)
    assert lib.endswith(mark)
    release.check_linux_elf(lib, "libcinder.so")
    for data, error in (
            (lib[:4] + b"\x01" + lib[5:], "64-bit"),
            (lib[:5] + b"\x02" + lib[6:], "little-endian"),
            (lib[:100], "header table"),
            (lib[:-1], "truncated"),
            (linux_elf(), "shared library"),
            (linux_elf(library=True, versions=b"GLIBCXX_3.4.30"), "no GLIBC"),
            (linux_elf(library=True, versions=b"GLIBC_2.35\0GLIBCXX_3.4.31"), "GLIBCXX_3.4.31"),
            (linux_elf(library=True, versions=b"GLIBC_2.35\0CXXABI_1.3.14"), "CXXABI_1.3.14")):
        try:
            release.check_linux_elf(data, "libcinder.so")
        except ValueError as e:
            assert error in str(e), e
        else:
            raise AssertionError(f"expected rejection for {error}")


def test_incomplete_linux_assets_stop_before_output(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    bundle = dist / "cinder-linux-x86_64.tar.gz"
    out, dl = tmp_path / "out", tmp_path / "dl"
    members = {**linux_extras(), "libcinder.so": linux_elf(library=True), "patcher/linux.py": b"# fake\n",
               "VERSION": BUILT.encode()}
    for bad, replacement in (("cinder-scan", None), ("cinder-scan", b"text"), ("libcinder.so", b""),
                             ("patcher/linux.py", None), ("cinder-scan", "link"), ("cinder-scan", "duplicate"),
                             ("patcher/buildinfo.py", None), ("patcher/mapapply.py", None), ("patcher/updater.py", None), ("VERSION", None),
                             ("patcher/buildinfo.py", "hardlink"), ("LICENSE", "duplicate"),
                             ("LICENSE", None), ("THIRD_PARTY_NOTICES.md", None), ("libcinder.so", b"placeholder"),
                             ("cinder-scan", b"\x7fELF" + b"junk" * 30), ("cinder-scan", linux_elf(machine=183)),
                             ("libcinder.so", linux_elf(library=True, machine=183)),
                             ("cinder-scan", linux_elf(interp=True)), ("cinder-scan", linux_elf(needed=True)),
                             ("libcinder.so", linux_elf(library=True, versions=b"GLIBC_2.38")),
                             ("libcinder.so", with_sections(linux_elf(library=True), debug_info=b"lines")),
                             ("archive", None)):
        with tarfile.open(bundle, "w:gz") as t:
            for name, data in members.items():
                if name == bad:
                    data = replacement
                if data is None:
                    continue
                info = tarfile.TarInfo("./" + name)
                if data == "duplicate":
                    t.addfile(tarfile.TarInfo(name))
                    data = members[name]
                if data in ("link", "hardlink"):
                    info.type = tarfile.SYMTYPE if data == "link" else tarfile.LNKTYPE
                    info.linkname = "libcinder.so"
                    data = b""
                info.size = len(data)
                t.addfile(info, io.BytesIO(data))
        if bad == "archive":
            bundle.write_bytes(b"broken")
        source = ("--dist", str(dist)) if replacement is None else ("--asset", str(bundle))
        r = run_release("--dry-run", *source, "--version", VERSION, "--build", BUILD,
                        "--out", str(out), "--dl-out", str(dl))
        assert r.returncode and bad in r.stderr and bundle.name in r.stderr, r.stderr
        assert "Traceback" not in r.stderr and not out.exists() and not dl.exists()


def test_debug_info_of_another_build_is_a_warning(tmp_path):
    dist, _ = fake_dist(str(tmp_path))
    name = "libcinder-linux-x86_64.debug.gz"
    found = {n: os.path.join(dist, n) for n in (name, "cinder-linux-x86_64.tar.gz")}
    assert release.debug_warnings(found) == [] == release.debug_warnings({name: found[name]})
    for bad, why in ((gzip.compress(with_sections(linux_elf(), build=b"\2" * 20)), "not from the build"),
                     (gzip.compress(linux_elf()), "not from the build"), (b"no gzip", "cannot be read")):
        with open(found[name], "wb") as f:
            f.write(bad)
        said = release.debug_warnings(found)
        assert len(said) == 1 and name in said[0] and why in said[0], said


def test_the_bundle_that_collect_makes_passes_the_check(tmp_path, monkeypatch):
    """Both from this checkout's modules: a module that isn't in the bundle any more must not be asked for."""
    repo, dist = tmp_path / "repo", tmp_path / "dist"
    for folder in ("patcher", "launcher"):
        shutil.copytree(os.path.join(REPO, folder), repo / folder, ignore=lambda at, names: [
            n for n in names if os.path.isdir(os.path.join(at, n)) or not n.endswith(".py")])
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        shutil.copy2(os.path.join(REPO, name), repo)
    (repo / "install/linux-pkg").mkdir(parents=True)
    shutil.copy2(os.path.join(REPO, "install", "linux-pkg", make_manifest.ICON), repo / "install/linux-pkg")
    for name, data in (("runtime/out/libcinder.so", linux_elf(library=True)), ("scanner/out/cinder-scan", linux_elf())):
        (repo / name).parent.mkdir(parents=True)
        (repo / name).write_bytes(data)
    monkeypatch.setattr(make_manifest, "REPO", str(repo))
    monkeypatch.setattr(make_manifest, "cinder_version", lambda: (VERSION, BUILT))
    monkeypatch.setattr(release.check_linux_abi, "problem", lambda path: None)      # it needs objdump and a whole library
    [name] = make_manifest.collect(str(dist))
    with tarfile.open(dist / name) as archive:
        packed = {n for n in archive.getnames() if n.startswith("patcher/")}
    assert {"patcher/linux.py", "patcher/updater.py"} <= packed and "patcher/phxpatch.py" not in packed
    release.check_linux_bundle(str(dist / name), name)


def test_staged_linux_bundle_is_checked_again(tmp_path, monkeypatch):
    dist, compat = fake_dist(str(tmp_path))
    copy = shutil.copy2

    def replaced(source, target):
        staged = copy(source, target)
        if os.path.basename(staged) == "cinder-linux-x86_64.tar.gz":
            with open(staged, "wb") as stream:
                stream.write(b"changed during staging")
        return staged

    monkeypatch.setattr(shutil, "copy2", replaced)
    try:
        release.main(["--dry-run", "--dist", dist, "--compat", compat, "--version", VERSION,
                      "--build", BUILD, "--out", str(tmp_path / "out"), "--dl-out", str(tmp_path / "dl")])
    except SystemExit as exc:
        assert "cannot read Linux archive" in str(exc)
    else:
        raise AssertionError("replacement accepted")
    assert not (tmp_path / "dl").exists()


MAC_INSTALLER = "Cinder Installer.app/Contents/"
MAC_APP = MAC_INSTALLER + "Resources/Cinder.app/Contents/"
MAC_LINK = MAC_APP + "Helpers/Cinder Link.app/Contents/"


def mac_files(built, stamp=b""):
    """Inert arm64 headers and the three bundles laid out by installer/mac/build.sh."""
    def header(kind):
        return struct.pack("<8I", 0xfeedfacf, 0x0100000c, 0, kind, 1, 8, 0, 0) + bytes(8)

    files = {MAC_APP + "MacOS/CinderUI": header(2),
             MAC_APP + "Resources/libcinder.dylib": header(6) + stamp}
    for path, exe, bundle_id in ((MAC_INSTALLER, "CinderInstaller", "dev.inimi.cinder.installer"),
                                 (MAC_APP, "Cinder", "dev.inimi.cinder"),
                                 (MAC_LINK, "CinderLink", "dev.inimi.cinder.link")):
        files[path + "Info.plist"] = plistlib.dumps({"CFBundleExecutable": exe, "CFBundleIdentifier": bundle_id,
                                                     "CFBundleShortVersionString": built, "CFBundleVersion": built})
        files[path + "MacOS/" + exe] = header(2)
    return files


def mac_zip(target, files, modes=None):
    with zipfile.ZipFile(target, "w") as z:
        for path, data in files.items():
            info = zipfile.ZipInfo(path)
            info.create_system = 3
            info.external_attr = (modes or {}).get(path, 0o100755 if "/MacOS/" in path else 0o100644) << 16
            z.writestr(info, data)


def test_mac_bundle_preflight(tmp_path):
    name = "CinderInstaller-macos-arm64.zip"
    archive = tmp_path / name
    files = mac_files(BUILT)
    mac_zip(archive, files)
    release.check_mac_bundle(archive, name)

    def rejected(bad, expected, modes=None):
        mac_zip(archive, bad, modes)
        try:
            release.check_mac_bundle(archive, name)
        except SystemExit as exc:
            assert expected in str(exc), exc
        else:
            raise AssertionError(f"accepted invalid {expected}")

    for key in files:
        rejected({k: v for k, v in files.items() if k != key}, key)
    exe = MAC_INSTALLER + "MacOS/CinderInstaller"
    lib = MAC_APP + "Resources/libcinder.dylib"
    rejected(files, exe, {exe: 0o100644})
    rejected(files, lib, {lib: 0o120777})
    rejected({**files, lib: b""}, lib)
    rejected({**files, exe: files[lib]}, exe)
    rejected({**files, lib: files[lib].replace(b"\x0c", b"\x07", 1)}, lib)
    rejected({**files, exe: files[exe][:32]}, exe)
    plist = MAC_APP + "Info.plist"
    rejected({**files, plist: b"bad plist"}, plist)
    rejected({**files, plist: b"<?xml version='1.0'?><plist>"}, plist)
    for field in ("CFBundleVersion", "CFBundleShortVersionString", "CFBundleExecutable", "CFBundleIdentifier"):
        info = plistlib.loads(files[plist])
        info[field] = "stale"
        rejected({**files, plist: plistlib.dumps(info)}, plist)
    helper = MAC_LINK + "Info.plist"
    rejected({**files, helper: mac_files("0.1.0+old")[helper]}, helper)
    import warnings
    with warnings.catch_warnings(), zipfile.ZipFile(archive, "a") as z:
        warnings.simplefilter("ignore", UserWarning)
        z.writestr(exe, files[exe])
    try:
        release.check_mac_bundle(archive, name)
    except SystemExit as exc:
        assert "duplicate" in str(exc) and exe in str(exc)
    else:
        raise AssertionError("duplicate installer accepted")


def test_mac_plist_only_rejected_before_output_and_after_copy(tmp_path):
    from unittest.mock import patch
    name = "CinderInstaller-macos-arm64.zip"
    dist, compat = fake_dist(str(tmp_path), names=[name])
    path = os.path.join(dist, name)
    plist = MAC_INSTALLER + "Info.plist"
    partial = {plist: mac_files(BUILT)[plist]}
    copy = shutil.copy2

    def replaced(source, target):
        staged = copy(source, target)
        if os.path.basename(staged) == name:
            mac_zip(staged, partial)
        return staged

    for at_copy in (False, True):
        mac_zip(path, mac_files(BUILT) if at_copy else partial)
        with patch.object(shutil, "copy2", replaced):
            try:
                release.main(["--dry-run", "--dist", dist, "--compat", compat, "--version", VERSION,
                              "--out", str(tmp_path / "out"), "--dl-out", str(tmp_path / "dl")])
            except SystemExit as exc:
                assert "MacOS/CinderInstaller" in str(exc), exc
            else:
                raise AssertionError("plist-only Mac installer accepted")
        assert not (tmp_path / "dl").exists()
        assert (tmp_path / "out").exists() == at_copy


def test_asset_names_from_docs():
    names = release.asset_names()
    assert names == NAMES, names
    # PROGRESS.md calls the macOS download CinderInstaller.dmg; docs/install.md (the authority) a .zip
    assert "CinderInstaller.dmg" not in names
    for n in names:
        make_manifest.classify(n)


def test_min_updater_must_be_a_version(tmp_path):
    # launchers read it with parse_version; a typo would be ignored without a word
    for bad in ("0.15", "v0.15.0", "0.15.0+abc", "latest"):
        try:
            make_manifest.make(str(tmp_path), str(tmp_path / "out"), None, version="0.15.0", min_updater=bad)
            raise AssertionError(f"{bad!r} taken")
        except ValueError as e:
            assert "X.Y.Z" in str(e)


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


def test_install_notes_name_one_file_for_each_system():
    notes = "\n".join(release.install_notes(ASSETS))
    assert f"- Ubuntu, Debian: `{PACKAGES[0]}`\n- Fedora, openSUSE: `{PACKAGES[1]}`\n- macOS: `{MAC}`" in notes
    assert "- Windows: `CinderInstaller-windows-x86_64.exe`" in notes
    assert "debug.gz" not in notes and "vpcore" not in notes and "tar.gz" not in notes
    # manifests are signed, the files are not: say who checks what
    assert "not signed" not in notes and "check the release's signature" in notes and "`SHA256SUMS`" in notes
    assert "Or download one file" not in "\n".join(release.install_notes(["vpcore-windows-x86_64.dll"]))


def test_notes_written_by_a_person(tmp_path):
    root = str(tmp_path)
    dist, compat = fake_dist(root, names=NAMES[:3])
    page, short, empty = (os.path.join(root, n) for n in ("page.md", "short.txt", "empty.txt"))
    for path, text in ((page, "Cinder 1.0 is here.\n\n- One thing\n"), (short, "The first release.\n"), (empty, "\n")):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
    base = ("--dist", dist, "--compat", compat, "--version", VERSION, "--build", BUILD, "--out", os.path.join(root, "out"))
    r = run_release(*base, "--notes-file", page, "--update-notes", short)
    assert r.returncode == 0, r.stdout + r.stderr
    notes = open(os.path.join(root, "out", "notes.md"), encoding="utf-8").read()
    assert notes.startswith("Cinder 1.0 is here.\n\n- One thing\n\n### Install\n") and "### New" not in notes
    assert json.load(open(os.path.join(root, "out", "dl", "manifest.json"), encoding="utf-8"))["notes"] == "The first release."
    for bad in (empty, os.path.join(root, "missing.txt")):
        r = run_release(*base[:-1], os.path.join(root, "bad"), "--notes-file", bad)
        assert r.returncode != 0 and bad in r.stderr and "Traceback" not in r.stderr, r.stderr


def test_update_notes():
    msgs = ["feat(installer): one-line installers", "plugin(NoTrack): block science", "fix: keep the map", "docs: x"]
    assert release.update_notes(msgs) == ("New:\n- One-line installers (installer)\n\nPlugins:\n- NoTrack: Block science"
                                          "\n\nFixed:\n- Keep the map")
    assert release.update_notes(["docs: only docs", "chore: tidy"]) is None
    long = release.update_notes([f"fix: change number {i} with a fairly long subject line" for i in range(500)])
    assert len(long) <= make_manifest.NOTES_MAX and long.endswith("(the full list is on the release page)")
    assert "\n- Change number 0 " in long and "**" not in long
    # what make_manifest.py accepts (it refuses more than NOTES_MAX)
    assert len(release.update_notes(["fix: " + "x" * 5000])) <= make_manifest.NOTES_MAX


def _tree(root):
    out = []
    for d, _, fs in os.walk(root):
        out += [os.path.relpath(os.path.join(d, f), root).replace(os.sep, "/") for f in fs]
    return sorted(out)


def test_the_same_released_time_gives_the_same_files(tmp_path):
    """The draft has to match the tree that was tested and signed."""
    root = str(tmp_path)
    dist, compat = fake_dist(root)
    same = ("--dist", dist, "--compat", compat, "--version", VERSION, "--build", BUILD, "--min-updater", "0.15.0")
    got = []
    for n, when in enumerate((RELEASED, RELEASED, "2026-12-19T00:00:00Z")):
        dl = os.path.join(root, f"dl{n}")
        r = run_release(*same, "--out", os.path.join(root, f"out{n}"), "--dl-out", dl, "--released", when)
        assert r.returncode == 0, r.stdout + r.stderr
        got.append({n: open(os.path.join(dl, n), "rb").read() for n in _tree(dl)})
    assert got[0] == got[1] and got[0]["manifest.json"] != got[2]["manifest.json"]
    for bad in (RELEASED + "\r", "", "2026-12-18", "now"):     # \r: $(python -c ...) on Windows
        r = run_release(*same, "--out", os.path.join(root, "bad"), "--released", bad)
        assert r.returncode == 2 and "must be a UTC time" in r.stderr, (bad, r.stderr)


def test_dry_run_and_dl_out(tmp_path):
    root = str(tmp_path)
    dist, compat = fake_dist(root)
    out, dl_out = os.path.join(root, "out"), os.path.join(root, "dl")
    r = run_release("--dist", dist, "--compat", compat, "--out", out, "--dl-out", dl_out,
                    "--version", VERSION, "--build", BUILD, "--released", RELEASED, "--min-updater", "0.15.0")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "Dry run: nothing was sent anywhere" in r.stdout and "MISSING" not in r.stdout
    assert "Warnings:" not in r.stdout, r.stdout

    # the GitHub assets: the docs names, same bytes as the inputs and dl/<version>/, what is at dl/ for Linux, SHA256SUMS
    assets = os.path.join(out, "assets")
    assert sorted(os.listdir(assets)) == sorted(ASSETS)
    sums = open(os.path.join(assets, "SHA256SUMS"), "rb").read()
    assert b"\r" not in sums
    lines = sums.decode().splitlines()
    assert [ln.split("  ")[1] for ln in lines] == ASSETS[:-1]
    for ln in lines:
        digest, name = ln.split("  ")
        data = open(os.path.join(assets, name), "rb").read()
        assert sha(data) == digest, name
        if name not in NAMES:
            assert data == open(os.path.join(out, "dl", name), "rb").read(), name
            continue
        assert data == open(os.path.join(dist, name), "rb").read(), name
        assert data == open(os.path.join(out, "dl", VERSION, name), "rb").read(), name

    # the /dl tree: what make_manifest.py writes for the same inputs, and --dl-out is a copy of it
    # (with a Linux bundle among the assets, make_manifest.py also writes the packages: install/linux-pkg)
    want = ["SHA256SUMS", "index.html", f"{VERSION}/manifest.json", "install.ps1", "install.sh", "manifest.json", "manifest.txt", *PACKAGES] + [f"{VERSION}/{n}" for n in NAMES]
    assert _tree(dl_out) == sorted(want), _tree(dl_out)
    ref = os.path.join(root, "ref")
    # release.py adds the changelog the updater shows (from the commits since the last tag)
    got = json.load(open(os.path.join(dl_out, "manifest.json"), encoding="utf-8"))
    assert got["min_updater"] == "0.15.0"
    assert got["notes_url"] == f"https://github.com/cindermod/cinder/releases/tag/v{VERSION}"
    make_manifest.make(dist, ref, compat, version=VERSION, build=BUILD, now=RELEASED, notes=got.get("notes"),
                       notes_url=got["notes_url"], min_updater="0.15.0")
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
    assert notes.startswith(f"Cinder {VERSION}.") and "`manifest.json` and `manifest.txt` are signed." in notes and "not signed" not in notes
    # for the AUR: this release's .deb
    pkgbuild = open(os.path.join(out, "aur", "PKGBUILD"), encoding="utf-8").read()
    assert f"pkgver={VERSION}\n" in pkgbuild and sha(open(os.path.join(dl_out, PACKAGES[0]), "rb").read()) in pkgbuild
    assert "aur" not in os.listdir(dl_out) and os.path.join(out, "aur") in r.stdout

    # --older: a page that lists the versions which are online
    old = os.path.join(root, "online")
    make_manifest.make(dist, old, compat, version="0.0.1", build="0.0.1+abc", now=RELEASED)
    r = run_release("--dist", dist, "--compat", compat, "--out", os.path.join(root, "next"), "--older", old,
                    "--version", VERSION, "--build", BUILD, "--released", RELEASED)
    assert r.returncode == 0, r.stdout + r.stderr
    page = open(os.path.join(root, "next", "dl", "index.html"), encoding="utf-8").read()
    assert "<summary>Cinder 0.0.1" in page and "0.0.1/" in page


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
    open(mac, "wb").write(open(os.path.join(fake_dist(os.path.join(root, "m"))[0], MAC), "rb").read())
    r = run_release("--dist", dist, "--asset", f"{mac}={MAC}", "--compat", compat,
                    "--out", os.path.join(root, "out-c"), "--version", VERSION)
    assert r.returncode == 0, r.stderr
    assert os.path.isfile(os.path.join(root, "out-c", "assets", MAC))


def test_embedded_versions(tmp_path):
    root = str(tmp_path)
    good, _ = fake_dist(os.path.join(root, "good"))
    found = {n: os.path.join(good, n) for n in NAMES}
    for n in NAMES:
        want = None if n.startswith(("cindercore", "libcinder")) else BUILT
        assert release.embedded_version(found[n], n) == want, n
    assert release.version_warnings(found, VERSION, HEAD) == []

    def warns(built, names=NAMES, head=HEAD, version=VERSION):
        d, _ = fake_dist(os.path.join(root, re.sub(r"\W", "_", built) or "empty"), names=names, built=built)
        return release.version_warnings({n: os.path.join(d, n) for n in names}, version, head)

    w = warns(f"0.8.0+{HEAD[:7]}")   # another version
    assert len(w) == 4 and all("says it is Cinder 0.8.0+" in x for x in w), w
    w = warns(f"{VERSION}+{HEAD[:7]}-dirty")   # uncommitted changes
    assert len(w) == 4 and all("was built from uncommitted changes" in x for x in w), w
    w = warns(f"{VERSION}+deadbee")   # another commit
    assert len(w) == 4 and all("was built from commit deadbee" in x for x in w), w
    w = warns(VERSION)   # no commit at all
    assert len(w) == 4 and all("without the commit" in x for x in w), w
    # an older Windows zip (no VERSION) does not get through
    d = os.path.join(root, "old-zip")
    os.makedirs(d)
    with zipfile.ZipFile(os.path.join(d, NAMES[0]), "w") as z:
        z.writestr("Cinder.exe", b"MZ")
    w = release.version_warnings({NAMES[0]: os.path.join(d, NAMES[0])}, VERSION, HEAD)
    assert len(w) == 1 and "does not say which Cinder build" in w[0], w


def test_probes_are_refused(tmp_path):
    from pathlib import Path
    names = [n for n in NAMES if release.runtime_binaries(os.path.join(fake_dist(str(tmp_path / "a"))[0], n), n)]
    assert len(names) == 4
    d, _ = fake_dist(str(tmp_path / "b"))
    release.refuse_probes({n: os.path.join(d, n) for n in NAMES})
    dll = os.path.join(d, "cindercore-windows-x86_64.dll")
    good = Path(dll).read_bytes()
    for mark in (b"probes.txt", "/probes.txt".encode("utf-16-le")):
        Path(dll).write_bytes(good + mark)
        try:
            release.refuse_probes({n: os.path.join(d, n) for n in NAMES})
            raise AssertionError("not refused")
        except ValueError as e:
            assert str(e).startswith("cindercore-windows-x86_64.dll was built with the research probes"), e
    # what is built without the define has none of it, and only the build for research sets it
    runtime = Path(REPO, "runtime")
    for f in [p for d in ("core", "ui", "plugins", "platform") for p in (runtime / d).rglob("*") if p.suffix in (".cpp", ".h", ".mm") and p.name != "probe.h"]:
        kept, depth = [], 0
        for line in f.read_text(encoding="utf-8").splitlines():
            if depth or line.startswith("#ifdef CINDER_PROBES"):
                depth += line.startswith("#if") - line.startswith("#endif")
                if depth == 1 and line.startswith("#else"):
                    depth = 0
                continue
            kept.append(line.split("//")[0])
        assert not re.search(r"probes\.txt|probes_install|probe\.h", "\n".join(kept)), f
    build = (runtime / "build.cmd").read_text(encoding="utf-8")
    assert build.count("CINDER_PROBES") == 1 and '"%TARGET%"=="probes" (set O=out\\probes& set DEFS= /DCINDER_PROBES&' in build
    assert "CINDER_PROBES" not in (runtime / "build.sh").read_text(encoding="utf-8")


def test_quickjs_commits(tmp_path):
    root = str(tmp_path)

    def warns(qjs, expected=QJS):
        d, _ = fake_dist(os.path.join(root, re.sub(r"\W", "_", str(qjs))), qjs=qjs)
        return release.quickjs_warnings({n: os.path.join(d, n) for n in NAMES}, expected)

    assert release.quickjs_commit(qjs_mark(QJS)) == QJS
    assert warns(QJS) == []
    # Windows standalone and bundled DLLs, Linux library and macOS library
    w = warns("deadbeef" * 5)
    assert len(w) == 4 and all("was built with QuickJS deadbeefdead, the submodule is " + QJS[:12] in x for x in w), w
    assert any(x.startswith("cindercore-windows-x86_64.dll ") for x in w)
    assert any("libcinder.so" in x for x in w) and any("libcinder.dylib" in x for x in w)
    w = warns(QJS + "-dirty")
    assert len(w) == 4 and all("local changes in QuickJS" in x for x in w), w
    w = warns(None)
    assert len(w) == 4 and all("does not say which QuickJS" in x for x in w), w
    w = warns("unknown")
    assert len(w) == 4 and all("does not say which QuickJS" in x for x in w), w
    w = warns(QJS, expected=None)
    assert len(w) == 4 and all("submodule's commit could not be read" in x for x in w), w
    # the submodule's gitlink of this checkout
    assert re.fullmatch(r"[0-9a-f]{40}", release.submodule_quickjs() or ""), "no QuickJS gitlink at HEAD"


def test_draft_needs_token(tmp_path):
    dist, compat = fake_dist(str(tmp_path))
    r = run_release("--dist", dist, "--compat", compat, "--out", os.path.join(str(tmp_path), "o"),
                    "--version", VERSION, "--draft")
    assert r.returncode == 2 and "GITHUB_TOKEN" in r.stderr
    r = run_release("--dist", dist, "--dry-run", "--draft")
    assert r.returncode == 2 and "not allowed with" in r.stderr
    # a draft takes its version from the commit titles: overrides stop it before any network
    r = run_release("--dist", dist, "--compat", compat, "--version", VERSION, "--draft", token=TOKEN)
    assert r.returncode == 1 and "--version / --build are for dry runs" in r.stderr, r.stderr
    # and it goes out signed, or not at all
    r = run_release("--dist", dist, "--compat", compat, "--draft", token=TOKEN)
    assert r.returncode == 2 and "--draft needs --signed" in r.stderr, r.stderr
    assert TOKEN not in r.stdout + r.stderr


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
        m = re.fullmatch(r"/repos/o/r/releases\?per_page=100&page=(\d+)", self.path)
        if m:
            page = int(m[1])
            return self._json(200, s["existing"][(page - 1) * 100:page * 100])
        if self.path == "/repos/o/r":
            return self._json(200, {"full_name": "o/r", "default_branch": "develop"})
        if self.path.startswith("/repos/o/r/git/ref/tags/"):
            return self._json(200 if self.path.endswith("/" + s.get("tag", "")) else 404, {"message": "Not Found"})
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


def test_runtime_check_follows_staged_copy(tmp_path):
    from unittest.mock import patch
    original = release.release_notes

    def replace_inputs(*args):
        # A concurrent rebuild changed the installer in dist after staging it.
        (tmp_path / "dist" / NAMES[2]).write_bytes(b"unfinished rebuild")
        return original(*args)

    with patch.object(release, "release_notes", replace_inputs):
        plan, _ = _plan(str(tmp_path))
    assert not plan["warnings"], plan["warnings"]


def test_draft_against_fake_github(tmp_path):
    plan, args = _plan(str(tmp_path))
    plan["head"] = "a" * 40
    with fake_github(head=plan["head"]) as (st, api):
        gh = release.GitHub("o/r", TOKEN, api=api)
        out = io.StringIO()
        rel, bad = release.make_draft(plan, args, gh, out=out)
        assert bad == [], bad
        assert st["release"] == {"tag_name": "v0.9.0", "target_commitish": "a" * 40, "name": "Cinder 0.9.0",
                                 "body": plan["notes"], "draft": True, "prerelease": False}
        assert [n for n, _ in st["assets"]] == ASSETS
        for (name, data), row in zip(st["assets"], plan["assets"]):
            assert data == open(row["path"], "rb").read(), name
        # the token goes to the API only, never to the storage the downloads redirect to
        for path, auth in st["auth"]:
            assert auth == (None if path.startswith("/storage/") else f"Bearer {TOKEN}"), (path, auth)
        assert any(p.startswith("/storage/") for p, _ in st["auth"])
        assert TOKEN not in out.getvalue()

    with fake_github(head=plan["head"], corrupt="cindercore-windows-x86_64.dll") as (st, api):
        rel, bad = release.make_draft(plan, args, release.GitHub("o/r", TOKEN, api=api), out=io.StringIO())
        assert len(bad) == 1 and bad[0].startswith("cindercore-windows-x86_64.dll: downloaded back"), bad

    # an upload that fails does not stop the others; the draft exists, so every file is accounted for
    with fake_github(head=plan["head"], fail_upload="cinder-linux-x86_64.tar.gz") as (st, api):
        rel, bad = release.make_draft(plan, args, release.GitHub("o/r", TOKEN, api=api), out=io.StringIO())
        assert bad == ["cinder-linux-x86_64.tar.gz: POST /uploads/repos/o/r/releases/1/assets: HTTP 500 Server Error"], bad
        assert [n for n, _ in st["assets"]] == [n for n in ASSETS if n != "cinder-linux-x86_64.tar.gz"]


def test_draft_takes_the_signed_folder(tmp_path):
    """--signed: only the tested folder with Cinder's signature, and only when the release made again is that one.
    Its manifests and signatures become assets, which is where CinderInstaller.exe looks. A made-up key."""
    saved = make_manifest.HERE, release.REPO
    try:
        _draft_takes_the_signed_folder(tmp_path)
    finally:
        make_manifest.HERE, release.REPO = saved


def _draft_takes_the_signed_folder(tmp_path):
    from pathlib import Path
    S = release.sign_release

    @contextlib.contextmanager
    def refused(words):
        try:
            yield
        except ValueError as e:
            assert words in str(e), e
        else:
            raise AssertionError("no error: " + words)

    root, seed = tmp_path / "checkout", b"a made-up key for these tests 01"
    key = "ssh-ed25519 " + base64.b64encode(S.updater._ssh_string(b"ssh-ed25519")
                                            + S.updater._ssh_string(S.ed25519.public_key(seed))).decode()
    shutil.copytree(os.path.join(REPO, "install"), root / "install", ignore=shutil.ignore_patterns("tests", "__pycache__"))
    (root / "launcher").mkdir()
    shutil.copyfile(os.path.join(REPO, "launcher", "updater.py"), root / "launcher" / "updater.py")
    S.pins(root, key)
    make_manifest.HERE, release.REPO = str(root / "install"), str(root)
    (tmp_path / "first").mkdir()
    plan, args = _plan(str(tmp_path / "first"), names=NAMES[:3])
    signed = tmp_path / "signed"
    shutil.copytree(plan["dl"], signed)
    args.signed, args.tested, args.released, args.min_updater = str(signed), S.look(root, signed), None, None

    with refused("not signed"):
        release.use_signed_options(args)
    S.write_signatures(signed, seed, key)
    release.use_signed_options(args)
    assert args.released == RELEASED          # the tested release's own time, without typing it again
    args.released = "2027-01-01T00:00:00Z"
    with refused("--released is not what"):
        release.use_signed_options(args)
    args.released, args.tested = RELEASED, "0" * 64
    with refused("not the one that was tested"):
        release.use_signed_options(args)

    args.out = str(tmp_path / "again")
    again = release.build(args)
    args.tested = S.look(root, signed)
    good = (signed / "manifest.txt.sig").read_bytes()
    (signed / "manifest.txt.sig").write_bytes((signed / "manifest.json.sig").read_bytes())   # changed since the first check
    with refused(""):
        release.add_signed(again, args.signed, args.tested)
    (signed / "manifest.txt.sig").write_bytes(good)
    assert len(again["assets"]) == 4       # nothing was added
    release.add_signed(again, args.signed, args.tested)
    names = ["manifest.json", "manifest.json.sig", "manifest.txt", "manifest.txt.sig"]
    assert [r["name"] for r in again["assets"]] == NAMES[:3] + ["SHA256SUMS"] + names
    with fake_github(head="a" * 40) as (st, api):
        rel, bad = release.make_draft(dict(again, head="a" * 40), args, release.GitHub("o/r", TOKEN, api=api), out=io.StringIO())
        assert bad == [] and [n for n, _ in st["assets"]][-4:] == names
        assert all(data == (signed / n).read_bytes() for n, data in st["assets"][-4:])   # the same list as /dl's

    # another file, or another commit: not what was signed
    (Path(args.dist) / NAMES[1]).write_bytes(b"MZ built again" + qjs_mark(QJS))
    args.out = str(tmp_path / "other")
    with refused("not the signed one"):
        release.add_signed(release.build(args), args.signed, args.tested)


@contextlib.contextmanager
def scratch_repo(root):
    """A small git repo standing in for this checkout (release.REPO): two commits, origin/main at
    the second. Yields (git, first, second)."""
    repo = os.path.join(root, "repo")
    os.makedirs(repo)
    git = lambda *a: subprocess.run(["git", "-C", repo, *a], check=True, capture_output=True, text=True).stdout.strip()  # noqa: E731
    git("init", "-q", "-b", "main")
    for k, v in (("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false"), ("tag.gpgsign", "false")):
        git("config", k, v)
    git("remote", "add", "origin", "https://github.com/o/r.git")
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", "feat: one")
    first = git("rev-parse", "HEAD")
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", "fix: two")
    second = git("rev-parse", "HEAD")
    git("update-ref", "refs/remotes/origin/main", second)
    saved = release.REPO, {k: os.environ.pop(k, None) for k in ("CINDER_VERSION", "CINDER_BUILD_HASH")}
    release.REPO = repo
    try:
        yield git, first, second
    finally:
        release.REPO = saved[0]
        for k, v in saved[1].items():
            if v is not None:
                os.environ[k] = v


def _clean_plan(plan, head, out):
    return dict(plan, head=head, version_source="git", dirty=False, out=out, warnings=[], missing=[])


def test_draft_refuses_locally(tmp_path):
    root = str(tmp_path)
    plan, args = _plan(root, names=NAMES[:3])
    with scratch_repo(root) as (git, first, second):
        out = os.path.join(release.REPO, "rel")   # an out folder inside the repo is not a change
        os.makedirs(out)
        open(os.path.join(out, "notes.md"), "w").write("x")
        args.version = args.build = None
        clean = _clean_plan(plan, second, out)
        first_ever = release.local_problems(clean, args)
        assert len(first_ever) == 1 and "--update-notes FILE" in first_ever[0], first_ever
        args.update_notes = "notes.txt"
        assert release.local_problems(clean, args) == []
        args.update_notes = None
        clean["prev"] = "v0.8.0"
        assert release.local_problems(clean, args) == []

        def problems(**change):
            return "\n".join(release.local_problems(dict(clean, **change), args))

        assert "missing assets: cinder-linux-x86_64.tar.gz" in problems(missing=plan["missing"])
        assert "was built from commit deadbee" in problems(warnings=["x.zip was built from commit deadbee, ..."])
        assert "comes from --version" in problems(version_source="--version")
        assert "the version is 0.0.0" in problems(version="0.0.0", tag="v0.0.0")
        args.version = VERSION
        assert "--version / --build are for dry runs" in problems()
        args.version = None
        os.environ["CINDER_BUILD_HASH"] = "abc"
        try:
            assert "CINDER_BUILD_HASH is set" in problems()
        finally:
            del os.environ["CINDER_BUILD_HASH"]
        # a dirty tree: an untracked file, then a changed tracked one
        open(os.path.join(release.REPO, "stray.txt"), "w").write("x")
        assert "uncommitted changes (stray.txt)" in problems()
        git("add", "stray.txt")
        assert "uncommitted changes (stray.txt)" in problems()
        git("rm", "-q", "--cached", "stray.txt")
        os.remove(os.path.join(release.REPO, "stray.txt"))
        # a tag that exists here (a bare tag, no release)
        git("tag", "v0.9.0", first)
        assert "the tag v0.9.0 already exists here" in problems()
        git("tag", "-d", "v0.9.0")
        assert release.local_problems(clean, args) == []
        # --asset files inside the repo are inputs, not changes (that file only, not its folder)
        os.makedirs(os.path.join(release.REPO, "mac"))
        mac = os.path.join(release.REPO, "mac", "CinderInstaller.zip")
        open(mac, "w").write("x")
        assert "uncommitted changes (mac/CinderInstaller.zip)" in problems()
        args.asset = [f"{mac}={MAC}"]
        assert release.local_problems(clean, args) == []
        open(os.path.join(release.REPO, "mac", "other.txt"), "w").write("x")
        assert "uncommitted changes (mac/other.txt)" in problems()
        shutil.rmtree(os.path.join(release.REPO, "mac"))
        args.asset = None
        # git that cannot run fails closed
        release.REPO = os.path.join(root, "not-a-repo")
        os.makedirs(release.REPO)
        p = problems()
        assert "could not run git status" in p and "could not check for a local tag" in p, p


def test_draft_refuses_on_github(tmp_path):
    root = str(tmp_path)
    plan, args = _plan(root)
    with scratch_repo(root) as (git, first, second):
        clean = _clean_plan(plan, second, plan["out"])
        with fake_github(head=second) as (st, api):
            assert release.remote_problems(clean, args, release.GitHub("o/r", TOKEN, api=api), "main") == []
        # a published release, on the second page of releases
        existing = [{"tag_name": f"v0.0.{i}", "draft": False} for i in range(150)]
        existing[120] = {"tag_name": "v0.9.0", "draft": False, "html_url": "https://github.example/o/r/releases/120"}
        with fake_github(head=second, existing=existing) as (st, api):
            p = release.remote_problems(clean, args, release.GitHub("o/r", TOKEN, api=api), "main")
        assert p == ["o/r already has a release for v0.9.0: https://github.example/o/r/releases/120"], p
        # a bare tag on GitHub (no release)
        with fake_github(head=second, tag="v0.9.0") as (st, api):
            p = release.remote_problems(clean, args, release.GitHub("o/r", TOKEN, api=api), "main")
        assert p == ["o/r already has a tag v0.9.0"], p
        # pushed, but not on main
        git("update-ref", "refs/remotes/origin/main", first)
        with fake_github(head=second) as (st, api):
            p = release.remote_problems(clean, args, release.GitHub("o/r", TOKEN, api=api), "main")
        assert p == [f"commit {second[:12]} is not on main: release from main"], p
        # not on GitHub at all
        with fake_github(head="c" * 40) as (st, api):
            p = "\n".join(release.remote_problems(clean, args, release.GitHub("o/r", TOKEN, api=api), "main"))
        assert "is not on GitHub yet: push it first" in p and TOKEN not in p
        assert "release" not in st


def test_the_release_branch_is_fetched(tmp_path):
    root = str(tmp_path)
    with scratch_repo(root) as (git, first, second):
        origin = os.path.join(root, "o", "r.git").replace(os.sep, "/")
        subprocess.run(["git", "clone", "-q", "--bare", release.REPO, origin], check=True, capture_output=True)
        subprocess.run(["git", "-C", origin, "tag", "v0.8.0", first], check=True, capture_output=True)
        git("remote", "set-url", "origin", origin)
        git("update-ref", "-d", "refs/remotes/origin/main")
        args = types.SimpleNamespace(repo="o/r")
        real_origin_is = release.origin_is
        try:
            release.origin_is = lambda url, repo: url.strip() == origin and repo == "o/r"   # a local stand-in
            assert release.fetch_release_branch(args) == "main"
        finally:
            release.origin_is = real_origin_is
        assert git("rev-parse", "refs/remotes/origin/main") == second
        assert git("rev-parse", "v0.8.0") == first   # tags fetched: the notes start there
        assert release.previous_tag() == "v0.8.0"
        git("remote", "set-url", "origin", "https://github.com/someone/else.git")
        try:
            release.fetch_release_branch(args)
            raise AssertionError("no error")
        except release.GitHubError as e:
            assert "is not github.com/o/r" in str(e)


def test_collect_stamps_the_windows_zip(tmp_path):
    root = str(tmp_path)
    app = os.path.join(root, "installer", "out", "pyi", "dist", "Cinder")
    os.makedirs(os.path.join(app, "_internal"))
    for n, data in (("Cinder.exe", b"MZ"), ("cindercore.dll", b"MZ dll"), ("vpcore.dll", b"MZ left over"), ("_internal/x.pyd", b"x")):
        open(os.path.join(app, n), "wb").write(data)
    open(os.path.join(root, "installer", "out", "version.txt"), "w").write(BUILT)
    saved = make_manifest.REPO
    make_manifest.REPO = root
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            assert make_manifest.collect(os.path.join(root, "dist")) == [NAMES[0]]
    finally:
        make_manifest.REPO = saved
    z = os.path.join(root, "dist", NAMES[0])
    assert sorted(zipfile.ZipFile(z).namelist()) == ["Cinder.exe", "VERSION", "_internal/x.pyd", "cinder-files.txt"]
    assert zipfile.ZipFile(z).read("cinder-files.txt") == b"Cinder.exe\n_internal/x.pyd\ncindercore.dll\n"
    assert release.embedded_version(z, NAMES[0]) == BUILT


def test_origin_must_be_the_repo():
    for url in ("git@github.com:cindermod/cinder.git", "git@github.com:cindermod/cinder",
                "https://github.com/cindermod/cinder.git", "https://github.com/cindermod/Cinder",
                "ssh://git@github.com/cindermod/cinder.git", "ssh://git@github.com:22/cindermod/cinder.git\n"):
        assert release.origin_is(url, "cindermod/cinder"), url
    for url in ("git@github.com:cindermod/cinder-old.git", "git@github.com:Someone/cindermod/cinder.git",
                "https://github.com/Someone/cinder.git", "https://github.com.evil/cindermod/cinder.git",
                "https://evil.example/github.com/cindermod/cinder.git", "git@gitlab.com:cindermod/cinder.git",
                "http://github.com/cindermod/cinder.git", "file:///github.com/cindermod/cinder.git",
                "C:/src/cindermod/cinder.git", "/github.com/cindermod/cinder", ""):
        assert not release.origin_is(url, "cindermod/cinder"), url


def test_token_never_in_errors(tmp_path):
    odd = "ghp_first\nsecond_half"   # a token with a newline: http.client puts the header in its error
    with fake_github() as (st, api):
        gh = release.GitHub("o/r", odd, api=api)
        try:
            gh.request("GET", "/repos/o/r")
            raise AssertionError("no error")
        except release.GitHubError as e:
            text = str(e) + repr(e)
            assert "ghp_first" not in text and "second_half" not in text, text
    assert release.GitHub("o/r", TOKEN).scrub(f"x Bearer {TOKEN} y {TOKEN!r}") == "x Bearer [token] y '[token]'"
    # main refuses such a token before using it
    dist, compat = fake_dist(str(tmp_path))
    saved = os.environ.get("GITHUB_TOKEN")
    os.environ["GITHUB_TOKEN"] = odd
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            rc = release.main(["--dist", dist, "--compat", compat, "--draft"])
    finally:
        if saved is None:
            del os.environ["GITHUB_TOKEN"]
        else:
            os.environ["GITHUB_TOKEN"] = saved
    assert rc == 2 and "is not a GitHub token" in err.getvalue() and "second_half" not in err.getvalue()


def test_token_and_network_errors(tmp_path):
    with fake_github() as (st, api):
        gh = release.GitHub("o/r", TOKEN, api=api)
        try:
            gh.request("GET", "/repos/o/r/nothing")
            raise AssertionError("no error")
        except release.GitHubError as e:
            assert "HTTP 404 Not Found" in str(e) and TOKEN not in str(e) and TOKEN not in repr(e)
        n = len(st["auth"])
        for url in ("https://evil.example/repos/o/r", "http://uploads.github.com/x", api.replace("127.0.0.1", "localhost") + "/x"):
            try:
                gh.request("GET", url)
                raise AssertionError(url)
            except release.GitHubError as e:
                assert "not sending the token" in str(e), e
        assert len(st["auth"]) == n   # nothing was sent
    real = release.GitHub("o/r", TOKEN)
    assert real.token_ok_for("https://api.github.com/repos/o/r") and real.token_ok_for("https://uploads.github.com/x")
    assert not real.token_ok_for("http://api.github.com/repos/o/r") and not real.token_ok_for("https://api.github.com.evil/x")
    # a connection that fails is a GitHubError (reported, no traceback)
    dead = release.GitHub("o/r", TOKEN, api=api)   # that server is gone now
    try:
        dead.request("GET", "/repos/o/r")
        raise AssertionError("no error")
    except release.GitHubError as e:
        assert TOKEN not in str(e)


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
