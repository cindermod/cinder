"""Builds cinder-setup_<version>_all.deb: Cinder's no-terminal installer for Debian and Ubuntu.

  python install/linux-pkg/make_deb.py --version 0.17.0 --out OUT

Browsers drop the exec bit on what they download, so a script or program needs a terminal before
it runs; a .deb opens in the desktop's software app (GNOME Software, App Center) with a double click.
The package holds no Cinder itself, only:

  /usr/bin/cinder-setup                          the menu entry's command (cinder-setup here)
  /usr/share/cinder-setup/install.sh             this checkout's install/install.sh
  /usr/share/applications/dev.inimi.Cinder.desktop   "Cinder" in the app menu
  /usr/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg
  /usr/share/doc/cinder-setup/copyright          its license

Cinder is installed per user, as with the one-line installer: the first click on "Cinder" runs
install.sh --window (a question, a progress window, the result), which downloads the newest release;
later clicks start Discord with Cinder. An install in alongside mode writes a per-user
dev.inimi.Cinder.desktop, which takes this entry's place for that user. There are no maintainer
scripts: dpkg's triggers refresh the menu and icon caches. The package's Depends bring what the
installer needs (Python, a brotli decoder, a downloader, zenity) and what Discord's app needs to start
(DISCORD_DEPENDS), so the installer never asks for sudo.

Removing the package removes the entry only; `cinder --uninstall` removes a user's Cinder.
Built without dpkg (ar + tar written here), byte for byte the same for the same inputs.
"""
import argparse, gzip, hashlib, io, os, re, tarfile

HERE = os.path.dirname(os.path.abspath(__file__))
INSTALL_SH = os.path.join(os.path.dirname(HERE), "install.sh")
PACKAGE = "cinder-setup"
# brotli: Discord ships Phoenix brotli-compressed. With a decoder there install.sh never needs a
# venv (python3-venv), and the scanner is cinder-scan, so Python needs no packages at all.
DEPENDS = "python3 (>= 3.9), python3-brotli | brotli, curl | wget, openssh-client, tar, zenity"
# What Discord's app itself needs to start and to draw (patcher/linux_needs.py), so that apt brings it and says
# before anything is installed when a system is too old; and what its features use.
DISCORD_DEPENDS = ("libc6 (>= 2.35), libstdc++6 (>= 12), libgcc-s1, libxkbcommon0, libxkbcommon-x11-0, libvulkan1, "
                   "mesa-vulkan-drivers | vulkan-icd, libwayland-client0")
# notify-send, with which Cinder says why Discord started without it. Recommended, not needed: Cinder works without, and apt
# and the software apps install what is recommended.
CINDER_RECOMMENDS = "libnotify-bin"
DISCORD_RECOMMENDS = ("libfontconfig1, libpulse0, libnss3, libnspr4, libatk-bridge2.0-0, libcups2, libgbm1, libcairo2, libpango-1.0-0, "
                      "libxcomposite1, libxdamage1, libxfixes3, libxrandr2, libva2, libva-drm2, libpipewire-0.3-0, libegl1, xdg-utils")
MTIME = 0   # fixed, so the same inputs give the same .deb


def control(version, installed_kb):
    return (f"Package: {PACKAGE}\n"
            f"Version: {version}\n"
            "Architecture: all\n"
            "Maintainer: Cinder <git@inimi.dev>\n"
            f"Installed-Size: {installed_kb}\n"
            f"Depends: {DEPENDS}, {DISCORD_DEPENDS}\n"
            f"Recommends: {CINDER_RECOMMENDS}, {DISCORD_RECOMMENDS}\n"
            "Section: net\n"
            "Priority: optional\n"
            "Description: installer for Cinder, plugins for Discord's new desktop app\n"
            " Adds \"Cinder\" to the app menu. The first time, it installs Cinder for you\n"
            " (no terminal, no root): it downloads Discord's new desktop app if needed\n"
            " and the newest Cinder release, then gets Cinder ready for that Discord.\n"
            " After that the menu entry opens Discord with Cinder.\n")


# (Debian's form for this file, which is in every package. The license itself is in base-files, a package that is always there)
COPYRIGHT = """Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Cinder
Source: https://github.com/cindermod/cinder

Files: *
Copyright: the Cinder contributors
License: GPL-3.0-or-later
 This program is free software: you can redistribute it and/or modify
 it under the terms of the GNU General Public License as published by
 the Free Software Foundation, either version 3 of the License, or
 (at your option) any later version.
 .
 This program is distributed in the hope that it will be useful,
 but WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 GNU General Public License for more details.
 .
 On Debian and Ubuntu the full text of the GNU General Public License
 version 3 is in /usr/share/common-licenses/GPL-3.
"""


def files(version):
    """(path in the package, mode, bytes)."""
    def read(name):
        with open(os.path.join(HERE, name), "rb") as f:
            return f.read()
    with open(INSTALL_SH, "rb") as f:
        install_sh = f.read()
    setup = read("cinder-setup").replace(b"@VERSION@", version.encode())
    desktop = read("dev.inimi.Cinder.desktop")
    # A checkout made on Windows can have CRLF line ends (.gitattributes pins LF here): "#!/bin/sh\r"
    # is "not found", and a CRLF .desktop is rejected. Refuse rather than ship that.
    for name, data in (("cinder-setup", setup), ("install.sh", install_sh), ("dev.inimi.Cinder.desktop", desktop)):
        if b"\r" in data:
            raise SystemExit(f"make_deb: {name} has CR line ends; check it out with LF (git add --renormalize .)")
    return [
        ("usr/bin/cinder-setup", 0o755, setup),
        ("usr/share/cinder-setup/install.sh", 0o644, install_sh),
        ("usr/share/applications/dev.inimi.Cinder.desktop", 0o644, desktop),
        ("usr/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg", 0o644, read("dev.inimi.Cinder.svg")),
        (f"usr/share/doc/{PACKAGE}/copyright", 0o644, COPYRIGHT.encode()),
    ]


def tar_gz(entries):
    """entries: (path, mode, bytes or None for a folder) -> .tar.gz bytes, root-owned, fixed times."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.GNU_FORMAT) as t:
        for path, mode, data in entries:
            ti = tarfile.TarInfo("./" + path if path else ".")
            ti.mode, ti.mtime, ti.uid, ti.gid, ti.uname, ti.gname = mode, MTIME, 0, 0, "root", "root"
            if data is None:
                ti.type = tarfile.DIRTYPE
                t.addfile(ti)
            else:
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode="wb", mtime=MTIME, compresslevel=9) as g:
        g.write(raw.getvalue())
    return out.getvalue()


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


def ar(members):
    """members: (name, bytes) -> a Unix ar archive, as dpkg reads it."""
    out = io.BytesIO()
    out.write(b"!<arch>\n")
    for name, data in members:
        out.write(f"{name:<16}{MTIME:<12}{0:<6}{0:<6}{0o100644:<8o}{len(data):<10}`\n".encode())
        out.write(data)
        if len(data) % 2:
            out.write(b"\n")
    return out.getvalue()


def build(version, out_dir):
    if not re.fullmatch(r"[0-9][0-9A-Za-z.+~-]*", version):
        raise SystemExit(f"make_deb: {version!r} is not a Debian version")
    fs = files(version)
    md5sums = "".join(f"{hashlib.md5(d).hexdigest()}  {p}\n" for p, _, d in fs).encode()
    # as dpkg-gencontrol counts it: each file rounded up to a KiB, plus one per folder
    kb = sum((len(d) + 1023) // 1024 for _, _, d in fs) + sum(1 for _, _, d in with_folders(fs) if d is None)
    ctrl = tar_gz([("", 0o755, None), ("control", 0o644, control(version, kb).encode()),
                   ("md5sums", 0o644, md5sums)])
    data = tar_gz(with_folders(fs))
    deb = ar([("debian-binary", b"2.0\n"), ("control.tar.gz", ctrl), ("data.tar.gz", data)])
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f"{PACKAGE}_{version}_all.deb")
    with open(path, "wb") as f:
        f.write(deb)
    return path


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--version", required=True, help="the package's version (the Cinder release it ships with)")
    ap.add_argument("--out", required=True, help="folder to write the .deb into")
    a = ap.parse_args()
    path = build(a.version, a.out)
    with open(path, "rb") as f:
        print(f"{path}  {os.path.getsize(path)} bytes  sha256 {hashlib.sha256(f.read()).hexdigest()}")


if __name__ == "__main__":
    main()
