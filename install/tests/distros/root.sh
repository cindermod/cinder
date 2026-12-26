#!/bin/sh
# What needs root in a container of the distribution tests. run.sh calls it; never run it on a computer of your own.
set -u
[ -f /cinder-distro-test ] || { echo "root.sh is only for the containers that run.sh starts" >&2; exit 2; }
state=/srv/cinder

# pm: the package manager. Its lists first (fresh), then packages without questions.
pm=
for p in apt-get dnf zypper pacman apk; do command -v $p >/dev/null 2>&1 && pm=$p && break; done
export DEBIAN_FRONTEND=noninteractive
# again COMMAND...: up to six times: a mirror doesn't answer, or is just being updated. What a try has downloaded stays
again() { a_n=0; until "$@"; do a_n=$((a_n + 1)); [ $a_n -lt 6 ] || return 1; sleep $((a_n * 6)); done; }
fresh() { again lists; }
lists() {
   case $pm in
      apt-get) apt-get update -q ;;
      dnf) : ;;
      zypper) zypper --non-interactive refresh || return 1
         # (its image can be a day ahead of the server: openssh needed another build of a package that the image has. This brings
         # both to the same day, and is how Tumbleweed is updated)
         ! grep -q '^ID=.*tumbleweed' /etc/os-release || zypper --non-interactive dup --no-recommends ;;
      pacman) pacman -Syu --noconfirm ;;   # (Arch supports no other way: a new package can need a new library)
      apk) apk update ;;
   esac
}
add() {
   case $pm in
      apt-get) apt-get install -y -q --no-install-recommends "$@" ;;
      dnf) dnf install -y -q --setopt=install_weak_deps=False "$@" ;;
      zypper) zypper --non-interactive install --no-recommends "$@" ;;
      pacman) pacman -S --needed --noconfirm "$@" ;;
      apk) apk add "$@" ;;
   esac
}
add_again() { again add "$@"; }
# known PACKAGE: could the package manager install it, under this name? What it says goes into known.txt
known() {
   case $pm in
      apt-get) apt-get install -s -q "$1" ;;
      dnf) dnf -q repoquery --whatprovides "$1" | grep . || { echo "no package has this name"; false; } ;;   # (it ends with 0 then too)
      zypper) zypper --non-interactive install --dry-run "$1" ;;
      pacman) pacman -Sp "$1" ;;
      apk) apk add -s "$1" ;;
   esac >/tmp/known.txt 2>&1
}
quiet() { "$@" >/tmp/root.txt 2>&1 || { r=$?; echo "FAIL  root: $* ended with $r"; tail -n 20 /tmp/root.txt; exit 1; }; }

what=$1; shift
case $what in
   user)      # a person without any rights, whose home is empty
      grep -q '^tester:' /etc/passwd || echo 'tester:x:4242:4242::/home/tester:/bin/sh' >>/etc/passwd   # private-check: ok, made up
      grep -q '^tester:' /etc/group || echo 'tester:x:4242:' >>/etc/group
      grep -q '^tester:' /etc/shadow || echo 'tester:*:20000:0:99999:7:::' >>/etc/shadow   # (without this line sudo calls the account locked)
      mkdir -p /home/tester && chown 4242:4242 /home/tester && chmod 700 /home/tester   # private-check: ok, made up
      mkdir -p $state && chmod 755 $state ;;
   sudo)      # sudo (which asks for no password here), curl and the packages after it
      quiet fresh
      quiet add_again sudo curl ca-certificates "$@"
      # (the installer runs zypper once, and that one stops at the first file it can't get: then they are here already)
      [ $pm != zypper ] || quiet again zypper --non-interactive install --download-only --no-recommends python3
      mkdir -p /etc/sudoers.d
      echo 'tester ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/tester && chmod 440 /etc/sudoers.d/tester
      # The installer goes on downloading as soon as sudo has installed Python. The server needs that Python too, so this
      # sudo, first in PATH, ends when the server answers.
      mkdir -p /usr/local/bin
      printf '#!/bin/sh\n%s "$@"; r=$?\nsh /distros/steps.sh served\nexit $r\n' "$(command -v sudo)" >/usr/local/bin/sudo
      chmod 755 /usr/local/bin/sudo ;;
   fresh) quiet fresh ;;
   add) quiet add_again "$@" ;;
   package)   # cinder-setup.deb, with what it recommends, as its users get it
      if [ "$1" = install ]; then
         quiet again apt-get install -y -q /t/www/dl/four/cinder-setup_9.3.0_all.deb
         quiet dpkg --verify cinder-setup
         echo "ok    apt installs $(dpkg-query -W -f '${Package} ${Version}: ${Status}' cinder-setup)"
      else
         quiet apt-get remove -y -q cinder-setup
         [ ! -e /usr/bin/cinder-setup ] && [ ! -e /usr/share/applications/dev.inimi.Cinder.desktop ] || { echo "FAIL  apt left the menu entry"; exit 1; }
         echo "ok    apt removes it, with its menu entry"
      fi ;;
   venv) [ $pm != apt-get ] || quiet add_again python3-venv ;;      # (elsewhere it comes with Python)
   known)
      # (it can also know the name and miss something else, or its server doesn't answer: its own words say which)
      bad= why=
      for p in "$@"; do
         known "$p" || { bad="$bad $p"; why="$why
$p: $(tail -n 12 /tmp/known.txt)"; }
      done
      if [ -z "$bad" ]; then echo "ok    $pm knows all $# package names: $*"
      else echo "FAIL  $pm can't install$bad (of: $*). It says:$why"; exit 1; fi ;;
   online) echo "$1" >$state/online ;;
   serve)     # runs as long as the container does. Python comes with the installer's own packages: until then it waits
      if [ -d /usr/local/share/ca-certificates ]; then to=/usr/local/share/ca-certificates run=update-ca-certificates      # Debian
      elif [ -d /etc/pki/trust/anchors ]; then to=/etc/pki/trust/anchors run=update-ca-certificates                          # openSUSE
      elif [ -d /etc/ca-certificates/trust-source/anchors ]; then to=/etc/ca-certificates/trust-source/anchors run=update-ca-trust   # Arch
      else to=/etc/pki/ca-trust/source/anchors run=update-ca-trust; fi                                                        # Fedora
      mkdir -p "$to" && cp /t/ca.crt "$to/cinder-distro-test.crt" && $run || exit 1
      until python3 -c 'import http.server, ssl' 2>/dev/null; do sleep 0.1; done
      exec python3 -I /distros/server.py /t/www /t/server.pem $state ;;
   asked) cat $state/asked ;;
   *) echo "root.sh: unknown: $what" >&2; exit 2 ;;
esac
