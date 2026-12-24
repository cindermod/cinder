"""Builds cinder-setup_<version>_all.deb: Cinder's no-terminal installer for Debian and Ubuntu
(setup_package.py says what is in it).

  python install/linux-pkg/make_deb.py --version 0.17.0 --out OUT

Built without dpkg (ar + tar written here), byte for byte the same for the same inputs.
"""
import argparse, email.utils, gzip, hashlib, io, os, re, sys, tarfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import setup_package as package  # noqa: E402

DOC = f"usr/share/doc/{package.NAME}"
# brotli: Discord ships Phoenix brotli-compressed. With a decoder there install.sh never needs a
# venv (python3-venv), and the scanner is cinder-scan, so Python needs no packages at all.
DEPENDS = (f"libc6 (>= {package.GLIBC}), python3 (>= 3.9), python3-brotli | brotli, curl | wget, openssh-client, zenity")
# What Cinder uses while Discord runs: plugins' web requests, WebP pictures, notifications, links, the clipboard.
RECOMMENDS = "libcurl4t64 | libcurl4, libwebp7, libnotify-bin, xdg-utils, wl-clipboard | xclip"


def control(version, installed_kb):
    return (f"Package: {package.NAME}\n"
            f"Version: {version}\n"
            "Architecture: all\n"
            "Maintainer: Cinder <git@inimi.dev>\n"
            f"Installed-Size: {installed_kb}\n"
            f"Depends: {DEPENDS}\n"
            f"Recommends: {RECOMMENDS}\n"
            "Section: net\n"
            "Priority: optional\n"
            f"Homepage: {package.HOMEPAGE}\n"
            f"Description: {package.SUMMARY[:1].lower()}{package.SUMMARY[1:]}\n"
            + "".join(f" {line}\n" for line in package.DESCRIPTION.splitlines()))


COPYRIGHT = f"""Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Cinder
Source: https://github.com/cindermod/cinder

Files: *
Copyright: 2026 Cinder's contributors
License: {package.LICENSE}
 On Debian and Ubuntu the license's text is in /usr/share/common-licenses/GPL-3, and it is in LICENSE next to this
 file. THIRD_PARTY_NOTICES.md is about what the installer downloads.
"""


def files(version, when, install_sh=package.INSTALL_SH):
    """setup_package.files, and what Debian wants beside them."""
    maintainer = re.findall(r"^Maintainer: (.*)$", control(version, 0), re.M)[0]
    changelog = (f"{package.NAME} ({version}) stable; urgency=medium\n\n"
                 f"  * The installer of Cinder {version}. What is new in Cinder:\n    {package.RELEASES}\n\n"
                 f" -- {maintainer}  {email.utils.formatdate(when)}\n")
    return sorted(package.files(version, DOC, install_sh)
                  + [(f"{DOC}/copyright", 0o644, COPYRIGHT.encode()),
                     (f"{DOC}/changelog.gz", 0o644, gz(changelog.encode()))])


def gz(data, when=0):
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode="wb", mtime=when, compresslevel=9) as g:
        g.write(data)
    return out.getvalue()


def tar_gz(entries, when):
    """entries: (path, mode, bytes or None for a folder) -> .tar.gz bytes, root-owned, everything from `when`."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.GNU_FORMAT) as t:
        for path, mode, data in entries:
            ti = tarfile.TarInfo("./" + path if path else ".")
            ti.mode, ti.mtime, ti.uid, ti.gid, ti.uname, ti.gname = mode, when, 0, 0, "root", "root"
            if data is None:
                ti.type = tarfile.DIRTYPE
                t.addfile(ti)
            else:
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))
    return gz(raw.getvalue(), when)


def with_folders(entries):
    """The files with every parent folder listed before them (dpkg wants the folders in data.tar)."""
    seen, out = set(), [("", 0o755, None)]
    for path, mode, data in entries:
        parts = path.split("/")[:-1]
        for i in range(1, len(parts) + 1):
            d = "/".join(parts[:i])
            if d not in seen:
                seen.add(d)
                out.append((d + "/", 0o755, None))
        out.append((path, mode, data))
    return out


def ar(members, when):
    """members: (name, bytes) -> a Unix ar archive, as dpkg reads it."""
    out = io.BytesIO()
    out.write(b"!<arch>\n")
    for name, data in members:
        out.write(f"{name:<16}{when:<12}{0:<6}{0:<6}{0o100644:<8o}{len(data):<10}`\n".encode())
        out.write(data)
        if len(data) % 2:
            out.write(b"\n")
    return out.getvalue()


def build(version, out_dir, when=0, install_sh=package.INSTALL_SH):
    """Writes the package into out_dir and returns its path. when: the time of the release, of everything in it."""
    package.check_version(version)
    fs = files(version, when, install_sh)
    md5sums = "".join(f"{hashlib.md5(d).hexdigest()}  {p}\n" for p, _, d in fs).encode()
    # as dpkg-gencontrol counts it: each file rounded up to a KiB, plus one per folder
    kb = sum((len(d) + 1023) // 1024 for _, _, d in fs) + sum(1 for _, _, d in with_folders(fs) if d is None)
    ctrl = tar_gz([("", 0o755, None), ("control", 0o644, control(version, kb).encode()),
                   ("md5sums", 0o644, md5sums)], when)
    data = tar_gz(with_folders(fs), when)
    deb = ar([("debian-binary", b"2.0\n"), ("control.tar.gz", ctrl), ("data.tar.gz", data)], when)
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f"{package.NAME}_{version}_all.deb")
    with open(path, "wb") as f:
        f.write(deb)
    return path


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--version", required=True, help="the package's version (the Cinder release it ships with)")
    ap.add_argument("--out", required=True, help="folder to write the .deb into")
    a = ap.parse_args()
    print(build(a.version, a.out, int(os.environ.get("SOURCE_DATE_EPOCH") or time.time())))


if __name__ == "__main__":
    main()
