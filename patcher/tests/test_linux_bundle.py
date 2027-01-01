"""The Linux release bundle (make_manifest.py --collect): cinder-scan goes in only as a static x86-64
ELF, and with mode 755 whatever its mode on disk. Builds nothing: a temp checkout with stand-ins.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_bundle.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, tarfile, tempfile

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, "install"))
sys.path.insert(0, os.path.join(REPO, "install", "tests"))
import make_manifest  # noqa: E402
from make_fixtures import ELF_X64, linux_elf, version_js  # noqa: E402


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


LIBRARY = linux_elf(ELF_X64 + version_js("0.9.0+test"), library=True)


def checkout(t, scanner, mode=0o755, library=LIBRARY, debug=linux_elf(library=True, debug=True)):
    """A temp checkout with a built libcinder.so and cinder-scan, as --collect reads them."""
    for rel, data in (("runtime/out/libcinder.so", library), ("runtime/out/libcinder.so.debug", debug),
                      ("scanner/out/cinder-scan", scanner),
                      ("LICENSE", b"license"), ("THIRD_PARTY_NOTICES.md", b"notices"), ("patcher/linux.py", b"#"),
                      ("launcher/updater.py", b"#")):
        path = os.path.join(t, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
    os.chmod(os.path.join(t, "scanner/out/cinder-scan"), mode)


def collect(t, version="0.9.0+test"):
    saved = make_manifest.REPO, make_manifest.cinder_version
    make_manifest.REPO = t
    make_manifest.cinder_version = lambda: (version.split("+")[0], version)
    try:
        make_manifest.collect(os.path.join(t, "dist"))
    finally:
        make_manifest.REPO, make_manifest.cinder_version = saved
    return os.path.join(t, "dist", "cinder-linux-x86_64.tar.gz")


def refused(t, version="0.9.0+test"):
    try:
        collect(t, version)
    except SystemExit as e:
        return str(e.code)
    raise AssertionError("collected")


def test_the_scanner_is_executable_in_the_bundle_whatever_its_mode_on_disk():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), mode=0o644)
        with tarfile.open(collect(t)) as tf:
            assert tf.getmember("cinder-scan").mode == 0o755


def test_the_bundle_does_not_say_who_built_it():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf())
        with tarfile.open(collect(t)) as tf:
            assert {"libcinder.so", "cinder-scan", "LICENSE", "patcher/linux.py", "VERSION"} <= set(tf.getnames())
            assert {(m.uid, m.gid, m.uname, m.gname) for m in tf} == {(0, 0, "", "")}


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


def test_only_a_library_that_users_can_load_goes_in_and_its_debug_data_stays_beside_the_bundle():
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf())
        with tarfile.open(collect(t)) as tf:
            assert not [n for n in tf.getnames() if "debug" in n]
        with open(os.path.join(t, "dist", "libcinder.so.debug"), "rb") as f:
            assert f.read() == linux_elf(library=True, debug=True)
        os.remove(os.path.join(t, "runtime/out/libcinder.so.debug"))
        assert "libcinder.so.debug" in refused(t)
    for library, why in ((linux_elf(library=True, debug=True), "debug data inside"),
                         (linux_elf(library=True, versions=b"GLIBC_2.38"), "GLIBC_2.38"),
                         (linux_elf(library=True, needed=["libasan.so.8"]), "needs libasan.so.8"),
                         (linux_elf(library=True, build=b"another build"), "another build")):
        with tempfile.TemporaryDirectory() as t:
            checkout(t, elf(), library=library)
            assert why in refused(t), why


def test_files_of_another_build_dont_go_in():
    import mapplatforms
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf())
        for version in ("0.9.0+other", "0.9.1+test"):
            assert "was built as Cinder 0.9.0+test, and this checkout is " + version in refused(t, version)
        collect(t, "0.9.0+test-dirty")   # something else than the runtime has changed: VERSION says dirty, and no release takes that
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), library=linux_elf(ELF_X64 + version_js("0.9.0+test-dirty"), library=True))
        assert "0.9.0+test-dirty, and" in refused(t)
        collect(t, "0.9.0+test-dirty")
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf(), library=linux_elf(library=True))
        assert "(it does not say)" in refused(t)
    with tempfile.TemporaryDirectory() as t:
        checkout(t, elf() + mapplatforms.SOURCE_MARK + b"0" * 64)
        for name in ("Cargo.lock", "src/main.rs"):
            os.makedirs(os.path.dirname(os.path.join(t, "scanner", name)), exist_ok=True)
            with open(os.path.join(t, "scanner", name), "wb") as f:
                f.write(b"source")
        assert "cinder-scan was built from other source" in refused(t)
        with open(os.path.join(t, "scanner/out/cinder-scan"), "wb") as f:
            f.write(elf() + mapplatforms.SOURCE_MARK + (mapplatforms.scanner_source(t) or "").encode())
        collect(t)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")
