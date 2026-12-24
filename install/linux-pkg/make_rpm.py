"""Builds cinder-setup-<version>-1.noarch.rpm: Cinder's no-terminal installer for Fedora and openSUSE
(setup_package.py says what is in it).

  python install/linux-pkg/make_rpm.py --version 0.17.0 --out OUT

Built without rpmbuild (the format is written here: a lead, a header of checksums, the header, a gzipped cpio),
byte for byte the same for the same inputs. install/tests/check_packages.sh lets rpm itself read and install it.
"""
import argparse, gzip, hashlib, io, os, struct, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import setup_package as package  # noqa: E402

LICENSES = f"usr/share/licenses/{package.NAME}"
LESS, GREATER, EQUAL, RPMLIB = 2, 4, 8, 1 << 24
# (name, comparison, version). By file or library where Fedora and openSUSE name the package differently.
REQUIRES = [("/bin/sh", 0, ""), ("/usr/bin/ssh-keygen", 0, ""), ("brotli", 0, ""), ("curl", 0, ""),
            ("hicolor-icon-theme", 0, ""), (f"libc.so.6(GLIBC_{package.GLIBC})(64bit)", 0, ""),
            ("python3", GREATER | EQUAL, "3.9"), ("tar", 0, ""), ("zenity", 0, ""),
            # what rpm itself has to know to read this file
            ("rpmlib(CompressedFileNames)", RPMLIB | LESS | EQUAL, "3.0.4-1"),
            ("rpmlib(FileDigests)", RPMLIB | LESS | EQUAL, "4.6.0-1"),
            ("rpmlib(PayloadFilesHavePrefix)", RPMLIB | LESS | EQUAL, "4.0-1"),
            ("rpmlib(RichDependencies)", RPMLIB | LESS | EQUAL, "4.12.0-1")]
# What Cinder uses while Discord runs: plugins' web requests, WebP pictures, notifications, links, the clipboard.
RECOMMENDS = [("(wl-clipboard or xclip)", 0, ""), ("/usr/bin/notify-send", 0, ""), ("/usr/bin/xdg-mime", 0, ""),
              ("libcurl.so.4()(64bit)", 0, ""), ("libwebp.so.7()(64bit)", 0, "")]
CHAR, INT16, INT32, STRING, BIN, STRINGS, I18N = 1, 3, 4, 6, 7, 8, 9   # the types of a tag


def header(tags, region):
    """tags: {number: (type, value)} -> an rpm header, all of it inside the region tag (what a checksum covers)."""
    index, data = [], b""
    for tag, (kind, value) in sorted(tags.items()):
        if kind in (STRING, I18N, STRINGS):
            values = [value] if isinstance(value, str) else value
            blob, count = b"".join(v.encode() + b"\0" for v in values), len(values)
        elif kind == BIN:
            blob, count = value, len(value)
        else:
            values = [value] if isinstance(value, int) else value
            size = {INT16: 2, INT32: 4}[kind]
            data += bytes(-len(data) % size)
            blob, count = struct.pack(f">{len(values)}{'H' if size == 2 else 'I'}", *values), len(values)
        index.append(struct.pack(">IIII", tag, kind, len(data), count))
        data += blob
    n = len(index) + 1
    index.insert(0, struct.pack(">IIII", region, BIN, len(data), 16))
    data += struct.pack(">IIiI", region, BIN, -16 * n, 16)
    return b"\x8e\xad\xe8\x01" + bytes(4) + struct.pack(">II", n, len(data)) + b"".join(index) + data


def cpio(entries, when):
    """entries: (path, mode with its type, bytes) -> a cpio archive ("newc"), as rpm reads it."""
    out = b""
    for i, (path, mode, data) in enumerate(entries + [("TRAILER!!!", 0, b"")], 1):
        name = (path if path == "TRAILER!!!" else "./" + path).encode() + b"\0"
        last = path == "TRAILER!!!"
        fields = (0 if last else i, mode, 0, 0, 1, 0 if last else when, len(data), 0, 0, 0, 0, len(name), 0)
        out += b"070701" + b"".join(b"%08x" % f for f in fields) + name
        out += bytes(-len(out) % 4) + data
        out += bytes(-len(out) % 4)
    return out


def depends(numbers, items):
    name, flags, version = numbers
    items = sorted(items)
    return {name: (STRINGS, [i[0] for i in items]), flags: (INT32, [i[1] for i in items]),
            version: (STRINGS, [i[2] for i in items])}


def build(version, out_dir, when=0, install_sh=package.INSTALL_SH):
    """Writes the package into out_dir and returns its path. when: the time of the release, of everything in it."""
    package.check_version(version)
    entries = [(path, 0o100000 | mode, data) for path, mode, data in package.files(version, LICENSES, install_sh)]
    entries += [(path, 0o040755, b"") for path in (f"usr/share/{package.NAME}", LICENSES)]   # the folders that are its own
    entries.sort()
    paths = ["/" + path for path, _, _ in entries]
    folders = sorted({os.path.dirname(p) + "/" for p in paths})
    many = len(entries)
    archive = cpio(entries, when)
    payload = io.BytesIO()
    with gzip.GzipFile(fileobj=payload, mode="wb", mtime=0, compresslevel=9) as g:
        g.write(archive)
    payload = payload.getvalue()
    head = header({
        100: (STRINGS, ["C"]),
        1000: (STRING, package.NAME), 1001: (STRING, version), 1002: (STRING, "1"),
        1004: (I18N, package.SUMMARY), 1005: (I18N, package.DESCRIPTION),
        1006: (INT32, when), 1007: (STRING, "localhost"), 1009: (INT32, sum(len(d) for _, _, d in entries)),
        1014: (STRING, package.LICENSE), 1016: (I18N, "Applications/Internet"),
        1020: (STRING, package.HOMEPAGE), 1021: (STRING, "linux"), 1022: (STRING, "noarch"),
        1028: (INT32, [len(d) for _, _, d in entries]), 1030: (INT16, [m for _, m, _ in entries]),
        1033: (INT16, [0] * many), 1034: (INT32, [when] * many),
        1035: (STRINGS, [hashlib.sha256(d).hexdigest() if m & 0o100000 else "" for _, m, d in entries]),
        1036: (STRINGS, [""] * many),
        1037: (INT32, [128 if p.startswith(LICENSES) and m & 0o100000 else 0 for p, m, _ in entries]),   # 128: a license
        1039: (STRINGS, ["root"] * many), 1040: (STRINGS, ["root"] * many),
        1044: (STRING, f"{package.NAME}-{version}-1.src.rpm"),     # (without one, rpm takes it for a source package)
        1045: (INT32, [0xFFFFFFFF] * many),
        1095: (INT32, [1] * many), 1096: (INT32, list(range(1, many + 1))), 1097: (STRINGS, [""] * many),
        1116: (INT32, [folders.index(os.path.dirname(p) + "/") for p in paths]),
        1117: (STRINGS, [os.path.basename(p) for p in paths]), 1118: (STRINGS, folders),
        1124: (STRING, "cpio"), 1125: (STRING, "gzip"), 1126: (STRING, "9"),
        5011: (INT32, 8), 5092: (STRINGS, [hashlib.sha256(payload).hexdigest()]), 5093: (INT32, 8),   # 8: SHA-256
        **depends((1047, 1112, 1113), [(package.NAME, EQUAL, f"{version}-1")]),
        **depends((1049, 1048, 1050), REQUIRES),
        **depends((5046, 5048, 5047), RECOMMENDS),
    }, 63)
    signature = header({
        269: (STRING, hashlib.sha1(head).hexdigest()), 273: (STRING, hashlib.sha256(head).hexdigest()),
        1000: (INT32, len(head) + len(payload)), 1004: (BIN, hashlib.md5(head + payload).digest()),
        1007: (INT32, len(archive)),
    }, 62)
    signature += bytes(-len(signature) % 8)
    lead = struct.pack(">4sBBHH66sHH16x", b"\xed\xab\xee\xdb", 3, 0, 0, 1,
                       f"{package.NAME}-{version}-1".encode()[:65], 1, 5)
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f"{package.NAME}-{version}-1.noarch.rpm")
    with open(path, "wb") as f:
        f.write(lead + signature + head + payload)
    return path


def main():
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    ap.add_argument("--version", required=True, help="the package's version (the Cinder release it ships with)")
    ap.add_argument("--out", required=True, help="folder to write the .rpm into")
    a = ap.parse_args()
    print(build(a.version, a.out, int(os.environ.get("SOURCE_DATE_EPOCH") or time.time())))


if __name__ == "__main__":
    main()
