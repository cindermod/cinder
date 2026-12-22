"""What a package from the internet may do to this machine when it is unpacked (tools/mapplatforms.py):
hostile packages, made here. No Discord files, no network.  python -m pytest tools/test_unpack_limits.py"""
import io
import os
import sys
import tarfile
import tracemalloc
import zipfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapplatforms as mp  # noqa: E402

brotli = pytest.importorskip("brotli")
MB = 1 << 20


def entry(name, data=b"", kind=b"0", size=None, magic=b"ustar  \0"):
    """One tar entry, whose header may lie about its size."""
    size = len(data) if size is None else size
    size = b"%011o\0" % size if size < 8 << 30 else b"\x80" + size.to_bytes(11, "big")
    head = name.encode().ljust(100, b"\0") + b"0000644\0" * 3 + size + b"0" * 11 + b"\0" + b" " * 8 + kind + b"\0" * 100 + magic
    head = head.ljust(512, b"\0")
    head = head[:148] + b"%06o\0 " % sum(head) + head[156:]
    return head + data + b"\0" * (-len(data) % 512)


def unpack(tmp_path, tar, end=b"\0" * 1024, name="p"):
    """The files that came out, or the refusal; with the most memory it took and the bytes on disk."""
    (tmp_path / "x.distro").write_bytes(brotli.compress(tar + end, quality=5))
    dest = tmp_path / name
    tracemalloc.start()
    try:
        mp.unpack_distro(str(tmp_path / "x.distro"), str(dest))
        out = {p.relative_to(dest).as_posix(): p.read_bytes() for p in dest.rglob("*") if p.is_file()}
    except ValueError as e:
        out = str(e)
    finally:
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()                       # also after another error: the next test counts from zero
    return out, peak, sum(p.stat().st_size for p in tmp_path.rglob("*") if p.is_file())


def test_ordinary_packages(tmp_path):
    deep = "files/" + "/".join(["a-long-folder-name"] * 5) + "/file.bin"
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:         # as Discord makes them
        for name, data in ((deep, b"deep"), ("files/a", b""), ("files/b", b"b" * 512), ("files/c", b"c" * 1500), ("other/d", b"d")):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.CHRTYPE, tarfile.DIRTYPE, tarfile.FIFOTYPE):
            info = tarfile.TarInfo("files/odd")
            info.type, info.linkname = kind, "/etc/passwd"
            t.addfile(info)
    out, _, _ = unpack(tmp_path, buf.getvalue(), b"")
    assert out == {deep[len("files/"):]: b"deep", "a": b"", "b": b"b" * 512, "c": b"c" * 1500}
    old = entry("files/e", b"e", kind=b"\0") + entry("x" * 90, b"", kind=b"5", magic=b"ustar\x0000")
    assert unpack(tmp_path, old, name="q")[0] == {"e": b"e"}


def test_a_lot_comes_out_of_the_last_bytes(tmp_path):
    """The decoder still has megabytes to give when the file's last byte is read."""
    for i, data in enumerate((b"\0" * (5 * MB), bytes(range(251)) * (5 * MB // 251), bytes(range(251)) * (9 * MB // 251))):
        packed = io.BytesIO(brotli.compress(data, quality=5))
        assert mp._Unbrotli(packed, mp._Limit(MB)).read(len(data) + 1) == data
        assert unpack(tmp_path, entry("files/x", data), name=f"p{i}")[0] == {"x": data}


def test_a_small_package_stays_small(tmp_path):
    bomb = entry("files/bomb", b"\0" * (40 * MB))
    out, peak, disk = unpack(tmp_path, bomb)
    assert "unpacks to more than 16 MB" in out and peak < 12 * MB and disk < 17 * MB
    # it counts what comes, also in parts that aren't written
    out, peak, disk = unpack(tmp_path, entry("skipped", b"\0" * (40 * MB)), name="q")
    assert "unpacks to more than 16 MB" in out and peak < 12 * MB


def test_headers_that_lie(tmp_path):
    n = iter(range(99))
    for tar, says in ((entry("files/x", b"\0" * 5000, kind=b"S", size=200 * MB), "a kind Discord's don't have"),      # sparse
                      (entry("x", b"9 a=b\n", kind=b"x"), "a kind Discord's don't have"),
                      (entry("L", b"files/" + b"a" * (3 * MB), kind=b"L"), "a name of"),
                      (entry("files/x", b"abc", size=3 << 30), "a file of"),
                      (entry("files/x", b"abc", size=9 << 30), "broken tar header"),
                      (entry("files/x", b"abc").replace(b"files/x", b"files/y"), "broken tar header"),
                      (b"\xff" * 512, "broken tar header")):
        out, peak, _ = unpack(tmp_path, tar, name=f"p{next(n)}")
        assert says in out and peak < 40 * MB, (says, out if isinstance(out, str) else list(out))
    for tar in (entry("files/x", b"abc", size=5000), entry("files/x", b"abc")[:300], entry("files/x", b"a" * 900)[:1100]):
        assert "ends in the middle" in unpack(tmp_path, tar, b"", name=f"p{next(n)}")[0]


def test_too_many_files(tmp_path, monkeypatch):
    monkeypatch.setattr(mp, "MAX_FILES", 50)
    assert "more than 50 files" in unpack(tmp_path, b"".join(entry(f"files/{i}") for i in range(51)))[0]


def test_an_old_brotli_is_named(tmp_path, monkeypatch):
    monkeypatch.setattr(brotli, "Decompressor", lambda: object())
    with pytest.raises(RuntimeError, match="1.2 or newer"):
        unpack(tmp_path, entry("files/x"))


def test_zip_packages(tmp_path):
    def packed(how, *files):
        with zipfile.ZipFile(tmp_path / "x.ipa", "w", how) as z:
            for name, data in files:
                z.writestr(name, data)
        return str(tmp_path / "x.ipa")
    everything = lambda rel: True                                                     # noqa: E731
    mp.unpack_zip(packed(zipfile.ZIP_DEFLATED, ("a/b", b"b" * 5000), ("../c", b"c")), str(tmp_path / "ok"), everything)
    assert [p.name for p in (tmp_path / "ok").rglob("*") if p.is_file()] == ["b"]
    with pytest.raises(ValueError, match="more than 16 MB"):
        mp.unpack_zip(packed(zipfile.ZIP_DEFLATED, ("a", b"\0" * (40 * MB))), str(tmp_path / "bomb"), everything)
    with pytest.raises(ValueError, match="packed in a way"):
        mp.unpack_zip(packed(zipfile.ZIP_LZMA, ("a", b"abc")), str(tmp_path / "lzma"), everything)


def test_the_list_of_files_in_a_zip(tmp_path):
    """Python reads the whole list before anything else, and keeps every entry: so its length is looked at first."""
    whole = tmp_path / "x.apk"
    with zipfile.ZipFile(whole, "w") as z:
        z.writestr("a", b"abc")
        z.comment = b"PK\5 a comment"
    assert (lambda d: [p.name for p in (tmp_path / "ok").iterdir()])(mp.unpack_zip(str(whole), str(tmp_path / "ok"), lambda rel: True)) == ["a"]
    one = b"PK\1\2" + b"\0" * 24 + b"\1\0" + b"\0" * 16 + b"a"                      # an entry of the list, 47 bytes
    many = one * (12 * MB // len(one))
    end = lambda size: b"PK\5\6" + b"\0" * 4 + b"\xff" * 4 + size.to_bytes(4, "little") + b"\0" * 6          # noqa: E731
    zip64 = b"PK\6\6" + (44).to_bytes(8, "little") + b"\0" * 20 + (1).to_bytes(8, "little") * 2 + len(many).to_bytes(8, "little") + b"\0" * 8
    locator = b"PK\6\7" + b"\0" * 4 + len(many).to_bytes(8, "little") + b"\1\0\0\0"
    for name, data, why in (("long", many + end(len(many)), "list of files of 1"), ("64", many + zip64 + locator + end(47), "zip64"),
                            ("none", b"x" * 100, "not a zip"), ("cut", many + end(len(many))[:-3], "not a zip"), ("empty", b"", "not a zip")):
        (tmp_path / name).write_bytes(data)
        tracemalloc.start()
        with pytest.raises(ValueError, match=why):
            mp.unpack_zip(str(tmp_path / name), str(tmp_path / (name + "-out")), lambda rel: True)
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        assert peak < 2 * MB, name


def test_names_that_are_not_files_on_every_system(tmp_path):
    """They are passed over, and the rest comes out."""
    odd = ["CON", "con.txt", "a/NUL", "a. ", "b.", "c /d", "e:f", "../g", "h//i", "/j", "k\x01"]
    out, _, _ = unpack(tmp_path, b"".join(entry("files/" + n, b"x") for n in odd) + entry("files/good", b"y"))
    assert out == {"good": b"y"}
    with zipfile.ZipFile(tmp_path / "x.apk", "w") as z:
        for n in odd + ["good"]:
            z.writestr(n, b"y")
    mp.unpack_zip(str(tmp_path / "x.apk"), str(tmp_path / "z"), lambda rel: True)
    assert [p.name for p in (tmp_path / "z").rglob("*") if p.is_file()] == ["good"]
