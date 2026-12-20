"""linux.py's phoenix_build_id and phoenix_id: a Phoenix binary's GNU build-id names its build for the
symbol cache, read from its PT_NOTE segment without hashing the file; a binary without one (or not an
ELF64) falls back to the sha256. A cached scan whose file size differs is not reused, by symbol_map
or by --status.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_build_id.py`.
"""
import hashlib, json, os, struct, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

linux.notify = lambda *a, **k: None


def note(ntype, name, desc):
    pad = lambda b: b + b"\0" * (-len(b) % 4)
    return struct.pack("<III", len(name), len(desc), ntype) + pad(name) + pad(desc)


def elf(notes, extra=b""):
    """A minimal ELF64 with one PT_LOAD (ignored) and one PT_NOTE segment holding `notes`."""
    phoff, phentsize, phnum = 64, 56, 2
    note_off = phoff + phentsize * phnum
    hdr = bytearray(64)
    hdr[:16] = b"\x7fELF\x02\x01\x01" + b"\0" * 9
    struct.pack_into("<HHIQQQIHHHHHH", hdr, 16, 3, 0x3E, 1, 0, phoff, 0, 0, 64, phentsize, phnum, 64, 0, 0)
    load = struct.pack("<IIQQQQQQ", 1, 5, 0, 0, 0, 0, 0, 0x1000)
    pnote = struct.pack("<IIQQQQQQ", 4, 4, note_off, note_off, note_off, len(notes), len(notes), 4)
    return bytes(hdr) + load + pnote + notes + extra


BID = bytes(range(1, 21))


def test_reads_the_gnu_build_id_after_other_notes():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "discord-phoenix")
        with open(p, "wb") as f:
            f.write(elf(note(1, b"GNU\0", b"\0" * 16) + note(3, b"GNU\0", BID)))
        assert linux.phoenix_build_id(p) == BID.hex()


def test_no_build_id_means_the_sha256():
    with tempfile.TemporaryDirectory() as d:
        p, root = os.path.join(d, "discord-phoenix"), os.path.join(d, "data")
        for raw in (elf(note(1, b"GNU\0", b"\0" * 16)), elf(note(3, b"XYZ\0", BID)), b"not an elf at all" * 8,
                    elf(note(3, b"GNU\0", BID))[:100]):
            with open(p, "wb") as f:
                f.write(raw)
            assert linux.phoenix_build_id(p) is None
            assert linux.phoenix_id(p, root) == hashlib.sha256(raw).hexdigest()


def test_symbol_cache_is_keyed_by_build_id_and_checks_the_size():
    with tempfile.TemporaryDirectory() as d:
        root = os.path.join(d, "data")
        os.makedirs(root)
        p = os.path.join(d, "discord-phoenix")
        with open(p, "wb") as f:
            f.write(elf(note(3, b"GNU\0", BID)))
        cache = os.path.join(root, "symbols-cache.json")
        scans = []

        def fake_run(scanner, phoenix, exe_id, report):
            scans.append(exe_id)
            return {"version": "linux-" + exe_id[:12], "symbols": {}, "fields": {}}, [], []

        hashed = []
        real_sha, real_run, real_req = linux.sha256_file, linux.run_scanner, linux.require_scanner
        real_bin = linux.scanner_binary
        linux.sha256_file = lambda path: hashed.append(path) or real_sha(path)
        linux.run_scanner, linux.require_scanner = fake_run, lambda: "/bin/true"
        linux.scanner_binary = lambda: "/bin/true"
        real_ph = linux.patcher_hash
        linux.patcher_hash = lambda: "p"
        try:
            m, _ = linux.symbol_map(p, cache)
            assert m["version"] == "linux-" + BID.hex()[:12]
            assert scans == [BID.hex()] and json.load(open(cache))[BID.hex()]["size"] == os.path.getsize(p)
            linux.symbol_map(p, cache)
            assert scans == [BID.hex()]   # reused
            with open(p, "ab") as f:      # same build-id, a different file
                f.write(b"\0" * 7)
            linux.symbol_map(p, cache)
            assert scans == [BID.hex(), BID.hex()]
            assert p not in hashed        # the binary itself was never hashed
        finally:
            linux.sha256_file, linux.run_scanner, linux.require_scanner = real_sha, real_run, real_req
            linux.scanner_binary, linux.patcher_hash = real_bin, real_ph


def test_status_judges_the_cache_as_symbol_map_does():
    """--status reads an entry of another size as no scan, as symbol_map does: both go through
    cache_entry."""
    import contextlib, io
    with tempfile.TemporaryDirectory() as d:
        root = os.path.join(d, "data")
        os.makedirs(root)
        p = os.path.join(d, "discord-phoenix")
        with open(p, "wb") as f:
            f.write(elf(note(3, b"GNU\0", BID)))
        with open(os.path.join(root, "linux.json"), "w") as f:
            json.dump({"phoenix": p, "version": "t"}, f)
        entry = {"modules": linux.modules_hash(), "map": {"version": "linux-x", "symbols": {}, "fields": {}},
                 "errors": [], "names": [], "patch_map": True}

        def scan_line(size):
            with open(os.path.join(root, "symbols-cache.json"), "w") as f:
                json.dump({BID.hex(): {**entry, "size": size}}, f)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(root)
            return next(l for l in out.getvalue().splitlines() if l.lstrip().startswith("scan"))

        assert "not yet" not in scan_line(os.path.getsize(p))
        assert "not yet" in scan_line(os.path.getsize(p) + 1)
        assert linux.cache_entry({"a": {"size": 1}}, "a", 2) is None
        assert linux.cache_entry({"a": {"size": 1}}, "a", None) == {"size": 1}   # unreadable file: no check
        assert linux.cache_entry({"a": {}}, "a", 2) == {}                         # an entry from before sizes


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
