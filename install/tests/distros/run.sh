#!/bin/sh
# Installs, updates and removes a finished Linux bundle of Cinder in containers of real distributions, as a normal user.
#
#   sh install/tests/distros/run.sh --bundle dist/cinder-linux-x86_64.tar.gz all
#   DOCKER=podman sh install/tests/distros/run.sh --bundle ... fedora debian-12
#
#   --bundle FILE     the bundle of `python3 install/make_manifest.py --collect dist` (docs/maintaining.md, Releasing, says how to build it)
#   --prepared DIR    what prepare.py made of it, to use it again
#   --discord FILE    also scan a real Discord (its bin/discord-phoenix). It is only read, never started
#   --keep-images     leave the images that this run had to download
#
# Discord and Cinder's server are stand-ins in the container (prepare.py, server.py, standin.c): nothing is asked of the real
# ones. The packages come from the distribution's own servers, and brotli from PyPI where the installer gets it there.
# Nothing of this computer is changed: a container sees two folders of the test, read-only, and is removed at the end, as is
# an image that wasn't here before.
set -u
here=$(cd "$(dirname "$0")" && pwd) || exit 2
all="ubuntu-22.04 ubuntu-24.04 debian-12 debian-13 fedora archlinux opensuse-tumbleweed opensuse-leap alpine"
image_of() {
   case $1 in
      ubuntu-22.04) echo docker.io/library/ubuntu:22.04 ;;
      ubuntu-24.04) echo docker.io/library/ubuntu:24.04 ;;
      debian-12) echo docker.io/library/debian:12 ;;
      debian-13) echo docker.io/library/debian:13 ;;
      fedora) echo docker.io/library/fedora:latest ;;
      archlinux) echo docker.io/library/archlinux:latest ;;
      opensuse-tumbleweed) echo docker.io/opensuse/tumbleweed:latest ;;
      opensuse-leap) echo docker.io/opensuse/leap:16 ;;
      alpine) echo docker.io/library/alpine:latest ;;
      *) return 1 ;;
   esac
}
usage() { sed -n '2,/^set -u/{/^set -u/d;s/^# \{0,1\}//;p;}' "$0"; echo "Distributions: $all"; exit "$1"; }

bundle='' prepared='' real='' keep='' distros=''
while [ $# -gt 0 ]; do
   case $1 in
      --bundle) bundle=${2:-}; shift ;;
      --prepared) prepared=${2:-}; shift ;;
      --discord) real=${2:-}; shift ;;
      --keep-images) keep=1 ;;
      -h | --help) usage 0 ;;
      all) distros="$distros $all" ;;
      *) image_of "$1" >/dev/null || { echo "run.sh: unknown distribution or option: $1" >&2; usage 2 >&2; }; distros="$distros $1" ;;
   esac
   [ $# -gt 0 ] && shift
done
[ -n "$distros" ] || usage 2 >&2
if [ -z "${DOCKER:-}" ]; then
   if command -v docker >/dev/null 2>&1; then DOCKER=docker; else DOCKER=podman; fi
fi
[ "$(uname -sm)" = "Linux x86_64" ] || { echo "run.sh: only for Linux on x86_64, as the bundle is" >&2; exit 2; }
"$DOCKER" version >/dev/null 2>&1 || { echo "run.sh: $DOCKER doesn't run here. It needs docker, or podman with DOCKER=podman" >&2; exit 2; }
[ -z "$real" ] || { [ -f "$real" ] && real=$(cd "$(dirname "$real")" && pwd)/$(basename "$real"); } || { echo "run.sh: --discord needs Discord's program, bin/discord-phoenix" >&2; exit 2; }

box='' image='' made=''
clean() {
   [ -z "$box" ] || "$DOCKER" rm -f "$box" >/dev/null 2>&1
   [ -z "$image" ] || [ -n "$keep" ] || "$DOCKER" rmi "$image" >/dev/null 2>&1
   box='' image=''
}
trap 'clean; rm -rf "$made"' EXIT
trap 'exit 130' INT TERM HUP
made=$(mktemp -d "${TMPDIR:-/tmp}/cinder-distros.XXXXXX") || exit 2
if [ -z "$prepared" ]; then
   [ -f "$bundle" ] || { echo "run.sh: needs --bundle FILE (or --prepared DIR)" >&2; exit 2; }
   python3 "$here/prepare.py" --bundle "$bundle" --out "$made/t" || exit 2
   prepared=$made/t
fi
prepared=$(cd "$prepared" && pwd) || exit 2

root() { "$DOCKER" exec -u 0 "$box" sh /distros/root.sh "$@"; }
user() { "$DOCKER" exec -u 4242:4242 -w /home/tester -e HOME=/home/tester -e USER=tester "$box" sh /distros/steps.sh "$@"; }   # private-check: ok, made up
# step NAME COMMAND...: its output on the screen and in the log; one that failed without a FAIL line gets one
step() {
   echo "-- $1"; s_name=$1; shift
   { "$@" || echo "$?" >"$made/failed"; } 2>&1 | tee "$made/step"
   if [ -f "$made/failed" ]; then
      rm -f "$made/failed"
      grep -q '^FAIL' "$made/step" || echo "FAIL  step $s_name ended early" | tee -a "$made/step"
   fi
   cat "$made/step" >>"$made/log"
}
# which IMAGE: its digest and when it was made. "latest" is another image after a while: with this in the log, a run that
# is red because of a new image can be told from one that is red because of Cinder.
which() {
   w_name=$("$DOCKER" image inspect --format '{{range .RepoDigests}}{{.}} {{end}}' "$1" 2>/dev/null)
   w_name=${w_name%% *}   # (an image that was made here has none: its id then)
   [ -n "$w_name" ] || w_name=$1@$("$DOCKER" image inspect --format '{{.Id}}' "$1" 2>/dev/null)
   w_made=$("$DOCKER" image inspect --format '{{.Created}}' "$1" 2>/dev/null)
   printf '%s, made %.10s\n' "$w_name" "${w_made:-unknown}"
}
pull() { "$DOCKER" pull -q "$1"; }      # (a registry that answers with an error now and then)
# ask COMMAND...: the words it prints, for the next step
ask() { "$@" 2>&1 | tr -d '\r'; }

one() {
   want=$(image_of "$1")
   echo; echo "== $1 ($want)"
   : >"$made/log"; used="no image"
   if ! "$DOCKER" image inspect "$want" >/dev/null 2>&1; then
      image=$want       # (first: a run that is stopped during the download removes it too)
      pull "$want" || { sleep 20; pull "$want"; } || { sleep 60; pull "$want"; } || { echo "FAIL  could not download $want" | tee -a "$made/log"; return; }
   fi
   used=$(which "$want")
   echo "image $used"
   box=cinder-distro-$1-$$
   # (label=disable: so that SELinux lets the container read the folders, without changing their labels)
   set -- --name "$box" --security-opt label=disable -v "$here:/distros:ro" -v "$prepared:/t:ro"
   for h in cinder.inimi.dev discord.com stable.dl2.discordapp.net; do set -- "$@" --add-host "$h:127.0.0.1"; done
   [ -z "$real" ] || set -- "$@" -v "$real:/discord-phoenix:ro"
   "$DOCKER" run -d "$@" "$want" sh -c ': >/cinder-distro-test; while :; do sleep 3600; done' >/dev/null || { echo "FAIL  no container" | tee -a "$made/log"; box=''; return; }
   n=0; until "$DOCKER" exec "$box" test -f /cinder-distro-test 2>/dev/null || [ $n = 50 ]; do n=$((n + 1)); sleep 0.2; done
   step "a user" root user
   step "the image as it is" user image
   case $want in *alpine*)
      step "packages" root fresh
      step "packages" root add curl python3 tar
      step "no glibc" user no-glibc
      return ;;
   esac
   step "sudo and what the message named" root sudo $(ask user base)
   grep -q '^FAIL' "$made/step" && return        # without its packages the other steps would only fail too
   if "$DOCKER" exec "$box" sh -c 'command -v python3' >/dev/null; then echo "note  Python is in this image"
   else step "what is missing" user asks; fi
   root online one
   "$DOCKER" exec -d -u 0 "$box" sh -c 'sh /distros/root.sh serve >/tmp/serve.txt 2>&1'
   step "install in a terminal" terminal
   grep -q '^FAIL' "$made/step" && return        # nothing is installed: the other steps would only fail too
   step "what it made" user first
   step "libraries" user libraries
   [ -z "$real" ] || step "a real Discord" user real
   step "status" user status
   step "package names" root known $(ask user names)
   step "start" user start
   root online two
   step "update" user update 9.1.0+2222222 2.0.101652
   step "ssh-keygen" root add "$(ask user names | grep '^openssh')"
   root online broken
   step "broken update" user broken
   root online four
   step "update by itself" user self
   step "Discord expired" user expired
   step "wget" root add wget
   step "install with wget" user wget
   step "helpers" root add $(ask user helpers)
   step "doctor" user doctor
   step "uninstall" user uninstall
   step "install again" user again
   step "uninstall with the settings" user purge
   step "without brotli" user unpack
   step "Python's venv" root venv
   step "a folder with a space and other letters" user elsewhere
   case $want in *debian* | *ubuntu*)      # (last: it brings programs that the steps before do without)
      step "the package for Debian and Ubuntu" root package install
      step "its menu entry" user package
      step "without the package" root package remove ;;
   esac
   root asked >"$made/asked"
   if grep -q '^200 cinder.inimi.dev/dl/linux/manifest.txt.sig$' "$made/asked"; then echo "ok    the signature was asked for"; else echo "FAIL  nobody asked for the signature"; fi | tee -a "$made/log"
}
# the only step with a terminal: the installer runs sudo there. (timeout: a question that nobody sees would wait forever)
terminal() { timeout 900 "$DOCKER" exec -t -u 4242:4242 -w /home/tester -e HOME=/home/tester -e USER=tester -e TERM=xterm "$box" sh /distros/steps.sh terminal; }   # private-check: ok, made up

bad=0
for d in $distros; do
   one "$d"
   clean
   f=$(grep -c '^FAIL' "$made/log"); o=$(grep -c '^ok' "$made/log")
   echo "== $d: $o ok, $f failed"
   echo "$d: $o ok, $f failed ($used)" >>"$made/sum"
   { [ "$f" = 0 ] && [ "$o" -gt 0 ]; } || bad=1
done
echo; cat "$made/sum"
exit $bad
