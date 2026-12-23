"""What the cinder-setup packages have in common: their files and what they say about themselves. make_deb.py
(Debian, Ubuntu), make_rpm.py (Fedora, openSUSE) and make_aur.py (Arch) put it into each system's format.

Browsers drop the exec bit on what they download, so a script or program needs a terminal before
it runs; a package opens in the desktop's software app (GNOME Software, App Center) with a double click.
The packages hold no Cinder itself, only:

  /usr/bin/cinder-setup                          the menu entry's command (cinder-setup here)
  /usr/share/cinder-setup/install.sh             the release's install.sh
  /usr/share/applications/dev.inimi.Cinder.desktop   "Cinder" in the app menu
  /usr/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg
  LICENSE and THIRD_PARTY_NOTICES.md             where the system keeps them

Cinder is installed per user, as with the one-line installer: the first click on "Cinder" runs
install.sh --window (a question, a progress window, the result), which downloads the newest release;
later clicks start Discord with Cinder. An install in alongside mode writes a per-user
dev.inimi.Cinder.desktop, which takes this entry's place for that user. There are no maintainer
scripts: the systems' own triggers refresh the menu and icon caches. What a package requires is what the
installer needs (Python, a brotli decoder, a downloader, zenity), so the installer never asks for sudo.

Removing the package removes the entry only; `cinder --uninstall` removes a user's Cinder.
"""
import os, re

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
INSTALL_SH = os.path.join(os.path.dirname(HERE), "install.sh")
NAME = "cinder-setup"
SUMMARY = "Installer for Cinder, plugins for Discord's new desktop app"
DESCRIPTION = """Adds "Cinder" to the app menu. The first time, it installs Cinder for you
(no terminal, no root): it downloads Discord's new desktop app if needed
and the newest Cinder release, then gets Cinder ready for that Discord.
After that the menu entry opens Discord with Cinder."""
HOMEPAGE = "https://cinder.inimi.dev"
RELEASES = "https://github.com/cindermod/cinder/releases"
LICENSE = "GPL-3.0-or-later"
GLIBC = "2.35"   # Discord's new app and Cinder need it (runtime/tools/check_linux_abi.py)


def check_version(version):
    if not re.fullmatch(r"[0-9][0-9A-Za-z.+~]*", version):
        raise SystemExit(f"{NAME}: {version!r} is not a version every package format takes")


def files(version, licenses, install_sh=INSTALL_SH):
    """[(path in the package, mode, bytes)], sorted by path. licenses: the folder for the license texts."""
    def read(*path):
        with open(os.path.join(*path), "rb") as f:
            return f.read()
    script = read(install_sh)
    setup = read(HERE, "cinder-setup").replace(b"@VERSION@", version.encode())
    desktop = read(HERE, "dev.inimi.Cinder.desktop")
    # A checkout made on Windows can have CRLF line ends (.gitattributes pins LF here): "#!/bin/sh\r"
    # is "not found", and a CRLF .desktop is rejected. Refuse rather than ship that.
    for name, data in (("cinder-setup", setup), ("install.sh", script), ("dev.inimi.Cinder.desktop", desktop)):
        if b"\r" in data:
            raise SystemExit(f"{NAME}: {name} has CR line ends; check it out with LF (git add --renormalize .)")
    return sorted([
        ("usr/bin/cinder-setup", 0o755, setup),
        ("usr/share/cinder-setup/install.sh", 0o644, script),
        ("usr/share/applications/dev.inimi.Cinder.desktop", 0o644, desktop),
        ("usr/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg", 0o644, read(HERE, "dev.inimi.Cinder.svg")),
    ] + [(f"{licenses}/{name}", 0o644, read(REPO, name).replace(b"\r\n", b"\n"))
         for name in ("LICENSE", "THIRD_PARTY_NOTICES.md")])
