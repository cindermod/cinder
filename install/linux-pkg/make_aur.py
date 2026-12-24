"""Writes PKGBUILD and .SRCINFO of cinder-setup for the AUR: Cinder's no-terminal installer for Arch
(setup_package.py says what is in it). tools/release.py writes both with every release; a person pushes them
once the release is online, since the package takes the release's .deb apart.

  python install/linux-pkg/make_aur.py --version 0.17.0 --deb cinder-setup_0.17.0_all.deb --out OUT
"""
import argparse, hashlib, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import setup_package as package  # noqa: E402

DEPENDS = [f"glibc>={package.GLIBC}", "brotli", "curl", "hicolor-icon-theme", "openssh", "python", "tar", "zenity"]
# What Cinder uses while Discord runs.
OPTDEPENDS = ["libnotify: notifications from plugins", "libwebp: WebP pictures in plugins", "wl-clipboard: copying on Wayland",
              "xclip: copying on X11", "xdg-utils: opening links and folders"]
URL = f"{package.HOMEPAGE}/dl/{package.NAME}_{{version}}_all.deb"

PKGBUILD = """# Maintainer: Cinder
# Made by install/linux-pkg/make_aur.py of Cinder with every release. Change it there.
pkgname={name}
pkgver={version}
pkgrel=1
pkgdesc="{summary}"
arch=('any')
url='{homepage}'
license=('{license}')
depends=({depends})
optdepends=({optdepends})
source=("{url}")
sha256sums=('{sha256}')

package() {{
    bsdtar -xf data.tar.gz -C "$pkgdir"
    # Arch has a folder for licenses, and no use for Debian's own files
    install -d "$pkgdir/usr/share/licenses/$pkgname"
    mv -t "$pkgdir/usr/share/licenses/$pkgname" "$pkgdir/usr/share/doc/$pkgname"/{{LICENSE,THIRD_PARTY_NOTICES.md}}
    rm -r "$pkgdir/usr/share/doc"
}}
"""


def pkgbuild(version, sha256):
    return PKGBUILD.format(name=package.NAME, version=version, summary=package.SUMMARY,
                           homepage=package.HOMEPAGE, license=package.LICENSE, depends=" ".join(f"'{d}'" for d in DEPENDS),
                           optdepends="\n            ".join(f"'{d}'" for d in OPTDEPENDS), url=URL.format(version="${pkgver}"), sha256=sha256)


def srcinfo(version, sha256):
    """What `makepkg --printsrcinfo` says about that PKGBUILD (the AUR reads this file only)."""
    fields = [("pkgdesc", package.SUMMARY), ("pkgver", version), ("pkgrel", "1"), ("url", package.HOMEPAGE), ("arch", "any"),
              ("license", package.LICENSE), *(("depends", d) for d in DEPENDS), *(("optdepends", d) for d in OPTDEPENDS),
              ("source", URL.format(version=version)), ("sha256sums", sha256)]
    return f"pkgbase = {package.NAME}\n" + "".join(f"\t{k} = {v}\n" for k, v in fields) + f"\npkgname = {package.NAME}\n"


def write(version, deb, out_dir):
    """Writes both files into out_dir, for this release's .deb."""
    package.check_version(version)
    with open(deb, "rb") as f:
        sha256 = hashlib.sha256(f.read()).hexdigest()
    os.makedirs(out_dir, exist_ok=True)
    for name, text in (("PKGBUILD", pkgbuild(version, sha256)), (".SRCINFO", srcinfo(version, sha256))):
        with open(os.path.join(out_dir, name), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    return out_dir


def main():
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    ap.add_argument("--version", required=True, help="the release's version")
    ap.add_argument("--deb", required=True, help="the release's .deb")
    ap.add_argument("--out", required=True, help="folder to write PKGBUILD and .SRCINFO into")
    a = ap.parse_args()
    print(write(a.version, a.deb, a.out))


if __name__ == "__main__":
    main()
