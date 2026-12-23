#!/bin/sh
# Lets each system's own tools read and install the cinder-setup packages, in containers (docker):
#   sh install/tests/check_packages.sh DL
# DL is a /dl tree (install/make_manifest.py OUT, tools/release.py --dl-out). Without what a package requires,
# since not every image has it and no network is used: what a requirement resolves to is not checked here.
# DOCKER names another docker; DEBIAN, FEDORA, SUSE and ARCH other images.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dl=$(cd "${1:?usage: check_packages.sh DL}" && pwd)
docker=${DOCKER:-docker}
work=$(mktemp -d "${TMPDIR:-/tmp}/cinder-packages.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM
set -- "$dl"/cinder-setup_*_all.deb "$dl"/cinder-setup-*.noarch.rpm
[ $# = 2 ] && [ -f "$1" ] && [ -f "$2" ] || { echo "$dl has not one .deb and one .rpm" >&2; exit 2; }
cp "$1" "$2" "$work"
version=${1##*/cinder-setup_}
version=${version%_all.deb}
python3 "$here/../linux-pkg/make_aur.py" --version "$version" --deb "$1" --out "$work/aur" >/dev/null
cat >"$work/installed.sh" <<'EOF'
# what every system must have after an install, and nothing of it after the package is gone
set -eu
case $1 in
there)
  test -x /usr/bin/cinder-setup
  sh -n /usr/bin/cinder-setup
  sh -n /usr/share/cinder-setup/install.sh
  grep -q '^Exec=cinder-setup' /usr/share/applications/dev.inimi.Cinder.desktop
  test -s /usr/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg
  test -s "$2/LICENSE"
  test -s "$2/THIRD_PARTY_NOTICES.md" ;;
gone)
  for f in /usr/bin/cinder-setup /usr/share/cinder-setup "$2"; do
    [ ! -e "$f" ] || { echo "$f is still there" >&2; exit 1; }
  done ;;
esac
EOF
chmod -R a+rX "$work"

in_container() {   # name, image, script
  echo "== $1 ($2)"
  $docker run --rm --network none -v "$work:/p:ro" "$2" sh -euc "$3" || { echo "FAILED: $1" >&2; exit 1; }
}

# (Debian's slim images leave /usr/share/doc out)
in_container deb "${DEBIAN:-debian:12}" '
  dpkg-deb --info /p/*.deb >/dev/null
  dpkg --force-depends -i /p/*.deb >/dev/null 2>&1
  dpkg --verify cinder-setup
  sh /p/installed.sh there /usr/share/doc/cinder-setup
  dpkg -P cinder-setup >/dev/null
  sh /p/installed.sh gone /usr/share/doc/cinder-setup'
# (a "!" command never stops a script under set -e by itself)
rpms='
  if rpm -K --nosignature /p/*.rpm | grep -v " digests OK"; then exit 1; fi
  rpm -i --nodeps --nosignature /p/*.rpm
  rpm -V --nodeps cinder-setup
  sh /p/installed.sh there /usr/share/licenses/cinder-setup
  rpm -e cinder-setup
  sh /p/installed.sh gone /usr/share/licenses/cinder-setup'
in_container "rpm, Fedora" "${FEDORA:-fedora:latest}" "$rpms"
in_container "rpm, openSUSE" "${SUSE:-opensuse/tumbleweed:latest}" "$rpms"
in_container AUR "${ARCH:-archlinux:base-devel}" '
  useradd builder
  cp -r /p/aur /build
  cp /p/*.deb /build
  chown -R builder /build
  cd /build
  su builder -c "makepkg --printsrcinfo" 2>/dev/null | diff .SRCINFO -
  su builder -c "makepkg --nodeps" >make.log 2>&1 || { cat make.log; exit 1; }
  pacman -Udd --noconfirm ./*.pkg.tar.zst >/dev/null 2>&1
  pacman -Qkk cinder-setup 2>/dev/null | grep " 0 altered files"
  sh /p/installed.sh there /usr/share/licenses/cinder-setup
  pacman -R --noconfirm cinder-setup >/dev/null 2>&1
  sh /p/installed.sh gone /usr/share/licenses/cinder-setup'
echo "All packages install and go away again."
