"""The Linux release bundle (make_manifest.py --collect): cinder-scan goes in only as a static x86-64
ELF, and with mode 755 whatever its mode on disk. Builds nothing: a temp checkout with stand-ins.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_bundle.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, tarfile, tempfile, types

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


def checkout(t, scanner, mode=0o755):
    """A temp checkout with a built libcinder.so and cinder-scan, as --collect reads them."""
    for rel, data in (("runtime/out/libcinder.so", elf()), ("scanner/out/cinder-scan", scanner),
                      ("LICENSE", b"license"), ("THIRD_PARTY_NOTICES.md", b"notices"), ("patcher/linux.py", b"#")):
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


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")
