"""The Linux release bundle (make_manifest.py --collect): cinder-scan goes in only as a static x86-64
ELF, and with mode 755 whatever its mode on disk; libcinder.so only without its debug info, which gets a
file of its own. Builds nothing: a temp checkout with stand-ins.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_bundle.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, gzip, io, os, struct, sys, tarfile, tempfile, time, types

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, "install"))
import make_manifest  # noqa: E402


def elf(machine=0x3E, interp=None):
    """A 64-bit little-endian ELF header for machine, with a PT_INTERP when interp is given."""
    head = bytearray(64)
    head[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<HH", head, 16, 3, machine)          # e_type ET_DYN, e_machine
    if not interp:
        return bytes(head)
    struct.pack_into("<Q", head, 32, 64)                   # e_phoff
    struct.pack_into("<HH", head, 54, 56, 1)               # e_phentsize, e_phnum
    data = interp.encode() + b"\0"
    ph = struct.pack("<IIQQQQQQ", 3, 4, 64 + 56, 0, 0, len(data), len(data), 1)
    return bytes(head) + ph + data


def elf_with(sections):
    """An ELF header, then these sections {name: bytes} and their table."""
    names, body, heads = b"\0", b"", [bytes(64)]
    for name, data in {**sections, ".shstrtab": None}.items():
        at = len(names)
        names += name.encode() + b"\0"
        data = names if data is None else data
        heads.append(struct.pack("<IIQQQQIIQQ", at, 1, 0, 0, 64 + len(body), len(data), 0, 0, 1, 0))
        body += data
    head = bytearray(elf())
    struct.pack_into("<Q", head, 40, 64 + len(body))                    # e_shoff
    struct.pack_into("<HHH", head, 58, 64, len(heads), len(heads) - 1)  # e_shentsize, e_shnum, e_shstrndx
    return bytes(head) + body + b"".join(heads)


def lib(build=b"\x01" * 20, **more):
    note = struct.pack("<III", 4, len(build), 3) + b"GNU\0" + build
    return elf_with({".note.gnu.build-id": note, **{"." + n: data for n, data in more.items()}})


def checkout(t, scanner, mode=0o755, so=elf(), debug=None):
    """A temp checkout with a built libcinder.so and cinder-scan, as --collect reads them."""
    files = [("runtime/out/libcinder.so", so), ("scanner/out/cinder-scan", scanner), ("patcher/linux.py", b"#"),
             ("LICENSE", b"license"), ("THIRD_PARTY_NOTICES.md", b"notices"), ("launcher/updater.py", b"#"),
             ("install/linux-pkg/dev.inimi.Cinder.svg", b"<svg/>")]
    for rel, data in files + ([("runtime/out/libcinder.so.debug", debug)] if debug else []):
        path = os.path.join(t, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
    os.chmod(os.path.join(t, "scanner/out/cinder-scan"), mode)


def collect(t, problem=None):
    saved = make_manifest.REPO, make_manifest.cinder_version, sys.modules.get("check_linux_abi")
    make_manifest.REPO = t
    make_manifest.cinder_version = lambda: ("0.9.0", "0.9.0+test")
    sys.modules["check_linux_abi"] = types.SimpleNamespace(problem=lambda so: problem)
    try:
        make_manifest.collect(os.path.join(t, "dist"))
    finally:
        make_manifest.REPO, make_manifest.cinder_version = saved[:2]
        if saved[2] is None:
            sys.modules.pop("check_linux_abi", None)
        else:
            sys.modules["check_linux_abi"] = saved[2]
    return os.path.join(t, "dist", "cinder-linux-x86_64.tar.gz")


def refused(t, problem=None):
    try:
        collect(t, problem)
    except SystemExit as e:
        return str(e.code)
    raise AssertionError("collected")


def test_the_scanner_is_executable_in_the_bundle_whatever_its_mode_on_disk():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), mode=0o644)
        with tarfile.open(collect(t)) as tf:
            assert tf.getmember("cinder-scan").mode == 0o755


def test_only_a_static_x86_64_scanner_goes_in():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(interp="/lib/ld-musl-x86_64.so.1"))
        assert "dynamically linked" in refused(t)
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(machine=0xB7))   # aarch64
        assert "not an x86-64" in refused(t)
    with tempfile.TemporaryDirectory() as t:
        checkout(t, b"#!/bin/sh\n")
        assert "not a 64-bit ELF" in refused(t)


def test_a_library_that_is_no_release_build_does_not_go_in():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf())
        assert refused(t, "too big") == "too big"   # runtime/tools/check_linux_abi.py, runtime/test/release_lib_test.sh


def test_no_debug_info_in_the_bundle():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), so=lib(debug_info=b"lines"))
        said = refused(t)
        assert "still has its debug info" in said and "build_linux_release.sh" in said, said
        assert os.listdir(os.path.join(t, "dist")) == []


def test_the_debug_info_is_a_file_of_its_own():
    debug = lib(debug_info=b"lines", debug_line=b"more")
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), so=lib(), debug=debug)
        collect(t)
        name = "libcinder-linux-x86_64.debug.gz"
        assert make_manifest.classify(name) == ("linux", "x86_64", "debug")
        with gzip.open(os.path.join(t, "dist", name)) as f:
            assert f.read() == debug
        with open(os.path.join(t, "dist", name), "rb") as f:
            assert b"libcinder.so.debug\0" in f.read(64)      # its name for gunzip -N: what .gnu_debuglink says
    for so, dbg in ((lib(b"\x02" * 20), debug), (elf(), elf())):   # another build's, or nobody's
        with tempfile.TemporaryDirectory() as t:
            checkout(t, elf(), so=so, debug=dbg)
            assert "is not from the build of" in refused(t)
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), so=lib())
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            collect(t)
        assert "crash reports of this build can't be read" in out.getvalue()


def test_collecting_twice_gives_the_same_files():
    saved = os.environ.get("SOURCE_DATE_EPOCH")
    os.environ["SOURCE_DATE_EPOCH"] = "1700000000"
    got = []
    try:
        for age in (0, 1000):
            with tempfile.TemporaryDirectory() as t:
                checkout(t, elf(), so=lib(), debug=lib(debug_info=b"x"))
                for folder, _, names in os.walk(t):
                    for n in names:
                        os.utime(os.path.join(folder, n), (time.time() - age, time.time() - age))
                bundle = collect(t)
                with tarfile.open(bundle) as tf:
                    assert {(m.uid, m.gid, m.uname, m.gname, m.mtime) for m in tf} == {(0, 0, "", "", 1700000000)}
                got.append([open(os.path.join(t, "dist", n), "rb").read() for n in sorted(os.listdir(os.path.dirname(bundle)))])
    finally:
        os.environ.pop("SOURCE_DATE_EPOCH") if saved is None else os.environ.update(SOURCE_DATE_EPOCH=saved)
    assert len(got[0]) == 2 and got[0] == got[1]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")
