#!/bin/sh
# One step of the distribution tests, as the user of the container (run.sh calls them in order):  sh steps.sh STEP
# Every step installs, starts or removes Cinder for real. Never run it on a computer of your own.
set -u
[ -f /cinder-distro-test ] || { echo "steps.sh is only for the containers that run.sh starts" >&2; exit 2; }
t=/tmp/cinder-steps
mkdir -p $t
data=$HOME/.local/share/cinder
cinder=$HOME/.local/bin/cinder
app=$HOME/.local/opt/cinder-phoenix
old_discord=2.0.101652 new_discord=2.0.101700     # prepare.py
fail=0

ok() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "FAIL  $2"; fail=$((fail + 1)); fi; }
# try COMMAND...: runs it, its text without colours in $t/said, its exit code in $rc
try() {
   "$@" >$t/raw 2>&1 </dev/null; rc=$?
   tr -d '\r' <$t/raw | sed "s/$(printf '\033')\[[0-9;?]*[A-Za-z]//g" >$t/said
}
said() { sed 's/^/        /' $t/said | tail -n 60; }
logged() { for l_f in "$@"; do [ ! -s "$l_f" ] || { echo "        the end of ${l_f##*/}:"; tail -n 40 "$l_f" | sed 's/^/        /'; }; done; }
# ends CODE TEXT: how the last command ended; what it said and logged is shown when that is wrong
ends() {
   if [ $rc = "$1" ]; then ok 0 "$2"; else ok 1 "$2: ended with $rc and not $1. It said:"; said; logged "$data/install.log"; fi
   # a program that this distribution doesn't have
   if grep -Ei '(command not found|: not found$|no such file or directory)' $t/said >$t/lacks; then ok 1 "no command is missing: $(head -n 5 $t/lacks)"; fi
}
says() { if tr -s ' \n' '  ' <$t/said | grep -qF -- "$1"; then ok 0 "it says: $1"; else ok 1 "it says: $1. It said:"; said; fi; }
silent() { if grep -E -- "$1" $t/said >$t/found; then ok 1 "$2:"; sed 's/^/        /' $t/found; else ok 0 "$2"; fi; }   # PATTERN TEXT: nothing like it
is() { ok "$([ "$1" = "$2" ]; echo $?)" "$3: $1$([ "$1" = "$2" ] || echo " (not $2)")"; }
installed() { cat "$data/app/VERSION" 2>/dev/null; }
discord() { sed -n 1p "$app/.cinder-phoenix" 2>/dev/null; }
# local_release: the installer without a server, which can't run before there is a Python
local_release() { env CINDER_ALLOW_LOCAL=1 CINDER_BASE_URL=/t/www/dl/one sh /t/www/dl/one/install.sh "$@"; }
# discord_starts with|without: opens Discord as the menu does, and what the stand-in says about it
discord_starts() {
   rm -f "$HOME/discord-was-started"
   try timeout 180 "$cinder"
   ends 0 "Discord starts and ends"
   [ $rc = 0 ] || logged "$data/launcher.log" "$data/vpcore.log" "$data/cindercore.log"
   is "$(cat "$HOME/discord-was-started" 2>/dev/null)" "$1 Cinder" "Discord started"
}
# without NAME...: $t/bin has every program of this system but these
without() {
   rm -rf $t/bin; mkdir $t/bin
   for f in /usr/bin/* /usr/sbin/* /bin/* /sbin/*; do [ -x "$f" ] && [ ! -e "$t/bin/${f##*/}" ] && ln -s "$f" "$t/bin/${f##*/}"; done
   for f in "$@"; do rm -f "$t/bin/$f"; done
}
everything() { (cd "$HOME" && LC_ALL=C ls -AR .); }
# the user's own files that Cinder takes the place of: a command and a menu entry
own_command='#!/bin/sh
# my own discord' own_entry='[Desktop Entry]
Type=Application
Name=My own Discord
Exec=true'
own_files() {
   is "$(cat "$HOME/.local/bin/discord")" "$own_command" "the user's own discord command is as it was"
   is "$(cat "$HOME/.local/share/applications/com.discord.libdiscord.desktop")" "$own_entry" "the user's own menu entry is as it was"
}

case $1 in
image)     # the distribution's image, with nothing added: the installer stops and says why
   if ldd --version 2>&1 | grep -qi musl; then echo "note  this system has musl, not glibc"; else echo "note  $(getconf GNU_LIBC_VERSION)"; fi
   try local_release --yes
   ends 1 "on the bare image the installer stops"
   echo "note  its message: $(grep -v '^  log: ' $t/said | grep . | tail -n 2 | tr '\n' ' ')"
   cp $t/said $t/said-first
   everything >$t/left
   ok "$(! grep -vE '^(\.|\./.*):$|^$|^(\.local|share|cinder|install\.log)$' $t/left >&2; echo $?)" "nothing but its log is left" ;;

base)      # the packages that the message on the bare image named, but Python
   sed -n 's/.*Install it with: sudo [a-z-]* [-a-zS]* *//p' $t/said-first | sed 's/^--needed //' | tr ' ' '\n' | grep -v '^python' ;;

asks)      # a downloader is there, Python isn't: every missing package in one message, and nobody is asked for a password
   mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
   printf '%s\n' "$own_command" >"$HOME/.local/bin/discord"; chmod 755 "$HOME/.local/bin/discord"
   printf '%s\n' "$own_entry" >"$HOME/.local/share/applications/com.discord.libdiscord.desktop"
   try local_release --yes
   ends 1 "without Python the installer stops"
   says "Cinder needs:"
   says "Install it with: sudo "
   if command -v brotli >/dev/null; then want=python; else want='python.* brotli'; fi      # (which unpacks Discord)
   ok "$(grep -q "Install it with: sudo .*$want" $t/said; echo $?)" "it names $want"
   sed -n 's/.*Install it with: sudo //p' $t/said ;;

served)    # waits for the server, once there is a Python to run it
   n=0; while command -v python3 >/dev/null && [ ! -e /srv/cinder/ready ] && [ $n -lt 300 ]; do n=$((n + 1)); sleep 0.1; done ;;

terminal)  # in a terminal, --yes installs them with sudo and goes on. Discord comes from the stand-in for its server
   # (the output is the terminal, so that the installer sees one)
   sh /distros/steps.sh served
   local_release --yes; rc=$?
   is $rc 0 "the installer's exit code in a terminal"
   [ $rc = 0 ] || logged "$data/install.log" ;;

first)     # what the first install made
   try python3 --version; ends 0 "Python is there now: $(cat $t/said)"
   is "$(installed)" 9.0.0+1111111 "Cinder"
   is "$(discord)" $old_discord "Discord"
   ok "$(grep -q cinder-install "$HOME/.local/bin/discord"; echo $?)" "the command discord opens Cinder"
   ok "$(grep -q X-Cinder "$HOME/.local/share/applications/com.discord.libdiscord.desktop"; echo $?)" "Discord's menu entry opens Cinder"
   ok "$([ ! -e "$HOME/.local/opt/.cinder-phoenix.cinder-download" ] && ! ls -d "$HOME"/.local/opt/.cinder-brotli.* >/dev/null 2>&1; echo $?)" "nothing of the download is left"
   is "$(sed -n 's/^py=//p' "$cinder")" /usr/bin/python3 "the launcher's Python"
   grep -E 'brotli' "$data/install.log" | sed 's/^/note  /' | sort -u | head -n 5 ;;

libraries) # what the release ships loads on this system
   try ldd "$data/app/libcinder.so"
   ends 0 "ldd reads libcinder.so"
   ok "$(! grep 'not found' $t/said >&2; echo $?)" "libcinder.so finds all its libraries: $(sed -n 's/^[[:space:]]*\([^ ]*\) => .*/\1/p' $t/said | tr '\n' ' ')"
   try ldd "$data/app/cinder-scan"
   ok "$(grep -Eq 'not a dynamic executable|statically linked' $t/said; echo $?)" "cinder-scan needs no library"
   try "$data/app/cinder-scan" scan "$app/bin/discord-phoenix" --out $t/map.json --errors $t/errors.json
   ends 0 "cinder-scan runs" ;;

real)      # --discord: the scan of a real Discord, which is only read
   try "$data/app/cinder-scan" scan /discord-phoenix --out $t/map.json --errors $t/errors.json
   ends 0 "cinder-scan reads a real Discord"
   n=$(sed -n 's/^cinder-scan: \([0-9]*\) symbols.*/\1/p' $t/said)
   ok "$([ "${n:-0}" -ge 80 ]; echo $?)" "it finds its functions: $(tail -n 1 $t/said)" ;;

status)
   try "$cinder" --status; ends 0 "cinder --status"
   says "Cinder $(installed)"; says "$app/bin/discord-phoenix"; says "Discord build 2.0."; says " scanned "
   silent 'CANNOT LOAD|missing|EXPIRED|WITHOUT' "it names no trouble"
   try "$cinder" --doctor --share; ends 0 "cinder --doctor --share"
   try sudo "$cinder"; ends 1 "sudo cinder"; says "run this as yourself, without sudo. Nothing was changed." ;;

helpers)   # the packages that cinder --doctor suggests, on X11 and on Wayland
   for w in "" wayland-0; do
      try env WAYLAND_DISPLAY=$w "$cinder" --doctor
      [ $rc = 0 ] || echo "FAIL"
      sed -n '/^Install .*missing.* with:$/{n;p;}' $t/said | sed 's/^ *sudo [a-z]* [-a-zS]* *\(--needed \)*//'
   done | tr ' ' '\n' | sort -u | grep . ;;

doctor)    # with them, nothing is missing
   for w in "" wayland-0; do
      try env WAYLAND_DISPLAY=$w "$cinder" --doctor
      ends 0 "cinder --doctor (${w:-X11})"
      silent MISS "with the packages it names, nothing is missing"
   done ;;

names)     # every package name the installer, cinder --doctor and install-linux.sh can say here
   sed '$d' /t/www/dl/one/install.sh >$t/install-functions.sh
   sh -c '. "$1"; os=linux; pm=$(pkg_mgr); for f in python tar dialog brotli curl awk find gzip; do pkg_names "$pm" $f; echo; done' sh $t/install-functions.sh >$t/names
   python3 -I -c '
import sys
sys.path.insert(0, sys.argv[1])
import linux
pm = linux.package_manager()
names = [*linux.PKGS[pm].values()]
try:
    import linux_needs      # what Discord itself needs
    names += [*linux_needs.PKGS[pm].values(), *(linux_needs.vulkan_drivers(pm) or {"": "mesa-vulkan-drivers"}).values()]
except ModuleNotFoundError:
    pass
print("\n".join(p for p in names if p))' "$data/app/patcher" >>$t/names || echo FAIL
   echo openssh-client openssh | tr ' ' '\n' | grep "$(command -v apt-get >/dev/null && echo client || echo 'openssh$')" >>$t/names   # (verify_manifest names it)
   sort -u $t/names | grep . ;;

start) discord_starts with
   ok "$([ -s "$data/vpcore.log" ] || [ -s "$data/cindercore.log" ]; echo $?)" "Cinder wrote its log"
   mkdir -p "$data/userplugins"; echo '// mine' >"$data/userplugins/mine.js"      # something of the user's, for the uninstall
   echo '{"plugins": {}}' >"$data/settings.json" ;;

update)    # over https, with the signature checked by python3 or, once it is there, by ssh-keygen
   try "$cinder" --update; ends 0 "cinder --update"
   is "$(installed)" "$2" "Cinder"; is "$(discord)" "$3" "Discord"
   if [ -x /usr/bin/ssh-keygen ]; then by="ssh-keygen"; else by="python3"; fi
   ok "$([ $by = python3 ] || ! sed -n '/^=====/h;/^=====/!H;${g;p;}' "$data/install.log" | grep -q 'no ssh-keygen that can'; echo $?)" "$by checked the release's signature"
   ok "$([ "$(cat "$data/settings.json")" = '{"plugins": {}}' ] || grep -q '"plugins"' "$data/settings.json"; echo $?)" "the settings are still there" ;;

broken)    # the new release can't run here: the start after the download puts the old one back
   before=$(installed)
   try "$cinder" --updates notify; ends 0 "cinder --updates notify"
   try "$cinder" --update-now; ends 0 "cinder --update-now"
   says "Cinder 9.2.0 is ready"
   discord_starts with
   is "$(installed)" "$before" "Cinder after a broken update"
   try "$cinder" --status; ends 0 "cinder --status"
   says "the install of Cinder 9.2.0 was rolled back"
   discord_starts with ;;

self)      # the next release goes in at the next start of Discord
   try "$cinder" --update-now; ends 0 "cinder --update-now"
   says "Cinder 9.3.0 is ready"
   discord_starts with
   is "$(installed)" 9.3.0+4444444 "Cinder"
   is "$(grep -c '^version=9.3.0' "$data/install.conf")" 1 "install.conf names it" ;;

expired)   # Discord says this build has expired; a newer one that Cinder knows takes its place
   logs=$HOME/.local/state/discord-phoenix/logs; mkdir -p "$logs"
   echo '{"step":"logging"} This build has expired' >"$logs/discord-desktop.log"
   if [ "$(discord)" = $old_discord ]; then
      try "$cinder" --status; ends 0 "cinder --status"; says "EXPIRED"
      try "$cinder" --update; ends 0 "cinder --update"
   else echo "note  the start before already brought the newer Discord"; fi
   is "$(discord)" $new_discord "Discord"
   ok "$([ ! -e "$app.old" ] && [ ! -e "$HOME/.local/opt/.cinder-phoenix.cinder-new" ]; echo $?)" "the old one is gone"
   echo '{"step":"logging"} the first start of the new one' >>"$logs/discord-desktop.log"
   try "$cinder" --status; ends 0 "cinder --status"
   silent EXPIRED "it isn't expired any more"
   discord_starts with ;;

wget)      # without curl: the distribution's own wget. And the other mode, which leaves the user's Discord alone
   without curl
   echo "note  $(wget --version 2>&1 | head -n 1)"
   try env PATH=$t/bin sh "$data/install.sh" --repair --mode alongside; ends 0 "a repair with wget"
   own_files
   ok "$(grep -q X-Cinder "$HOME/.local/share/applications/dev.inimi.Cinder.desktop"; echo $?)" "Cinder has a menu entry of its own"
   try sh "$data/install.sh" --repair --mode replace; ends 0 "back to the first mode"
   ok "$(grep -q cinder-install "$HOME/.local/bin/discord"; echo $?)" "the command discord opens Cinder"
   discord_starts with ;;

again)     # an install over nothing, after the uninstall, in the terminal of an app from Snap
   snap="$HOME/snap/editor/1/.local/share"
   try env XDG_DATA_HOME="$snap" sh /t/www/dl/four/install.sh --yes; ends 1 "Discord's app is still there and no record names it: --yes doesn't take it"
   says " --phoenix ~/'.local/opt/cinder-phoenix'"
   try env XDG_DATA_HOME="$snap" sh /t/www/dl/four/install.sh --yes --phoenix "$app"; ends 0 "a new install"
   ok "$([ ! -e "$HOME/snap" ]; echo $?)" "nothing went into that app's folder"
   is "$(installed)" 9.3.0+4444444 "Cinder"
   discord_starts with ;;

uninstall) # what it promises to leave is all that is left
   try "$cinder" --uninstall; ends 0 "cinder --uninstall"
   says "Settings and plugins stay in ~/.local/share/cinder"
   own_files
   is "$(cat "$data/userplugins/mine.js")" "// mine" "the user's plugin is there"
   ok "$([ -f "$data/settings.json" ] && [ -x "$app/bin/discord-phoenix" ]; echo $?)" "the settings and the downloaded Discord are there"
   LC_ALL=C ls -A "$data" >$t/left
   # (.json.tmp.: Discord ended while Cinder wrote that file. It goes with --purge)
   ok "$(! grep -vxE '\.cinder-folder|settings\.json(\.last-good\.json)?|datastore\.json|userplugins|themes|.*\.log(\.1)?|health\.json|user-plugins(-running)?\.json|errors\.json|msglog\.jsonl|notification-log\.json|core\.lock|cinder\.lock|[a-z-]*\.json\.tmp\.[0-9A-Za-z]{6}' $t/left >&2; echo $?)" \
      "in Cinder's folder only the user's data is left: $(tr '\n' ' ' <$t/left)"
   ok "$(! grep -rlE 'X-Cinder|cinder-install|cinder' "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.config" >&2 2>/dev/null; echo $?)" "no command, menu entry or link of Cinder's is left"
   ok "$(! ls -d /tmp/cinder-install.* /tmp/cinder-scan-* >&2 2>/dev/null; echo $?)" "no temporary folder is left" ;;

purge)
   try "$cinder" --uninstall --purge; ends 0 "cinder --uninstall --purge"
   own_files
   ok "$([ ! -e "$data" ]; echo $?)" "Cinder's folder is gone$([ ! -e "$data" ] || echo ": $(ls -A "$data" | tr '\n' ' ')")"
   ok "$([ -x "$app/bin/discord-phoenix" ]; echo $?)" "the downloaded Discord stays, as it said" ;;

unpack)    # Python is there, brotli isn't, and nothing is installed or downloaded any more
   rm -rf "$app"
   without brotli node
   if python3 -c 'import venv, ensurepip' 2>/dev/null; then echo "note  Python can make a venv here: brotli comes from PyPI"
   else
      try env PATH=$t/bin sh /t/www/dl/four/install.sh --yes
      ends 1 "without brotli the installer stops"
      says "Cinder needs: brotli. Install it with: sudo apt install"
      silent venv "it asks for nothing else"
   fi ;;

elsewhere) # started in a virtual environment, for a folder with a space and letters outside ASCII in its path, when Discord opened at login already
   default=$data data="$HOME/my disk/Jörg 日本/cinder" login=$HOME/.config/autostart/com.discord.libdiscord.desktop
   at_login() { rm -f "$HOME/discord-was-started"; try timeout 180 sh -c "$(sed -n 's/^Exec=//p' "$login")"; is "$(cat "$HOME/discord-was-started" 2>/dev/null)" "$1 Cinder" "Discord opened at login"; }
   rm -rf "$default"       # (the log of the step before)
   mkdir -p "${login%/*}"
   printf '[Desktop Entry]\nType=Application\nName=Discord\nExec=%s\n' "$app/bin/discord-phoenix" >"$login"; cp "$login" $t/login
   try python3 -m venv --without-pip $t/venv; ends 0 "a virtual environment"
   try env CINDER_DATA_DIR="$data" PATH="$t/venv/bin:$t/bin" sh /t/www/dl/four/install.sh --yes; ends 0 "an install in it, without brotli"
   ok "$(grep -q 'setting up a Python venv in .* for brotli' "$data/install.log"; echo $?)" "brotli came from PyPI"
   ok "$(! ls -d "$HOME"/.local/opt/.cinder-brotli.* >&2 2>/dev/null; echo $?)" "it is gone again"
   is "$(sed -n 's/^py=//p' "$cinder")" /usr/bin/python3 "the launcher's Python"
   rm -rf $t/venv
   try "$cinder" --status; ends 0 "cinder --status when the environment is gone"
   discord_starts with
   at_login with
   mv "$cinder" $t/cinder; at_login without; mv $t/cinder "$cinder"
   # another terminal, which knows nothing of that folder
   try sh /t/www/dl/four/install.sh --repair; ends 0 "a repair in another terminal"
   ok "$([ ! -e "$default" ]; echo $?)" "it made no second Cinder$([ ! -e "$default" ] || echo ": $(ls -A "$default" | tr '\n' ' ')")"
   try sh /t/www/dl/four/install.sh --uninstall --purge; ends 0 "an uninstall in another terminal"
   ok "$([ ! -e "$data" ] && [ ! -e "$cinder" ] && [ ! -e "$default" ]; echo $?)" "Cinder is gone"
   ok "$([ "$(cat "$login")" = "$(cat $t/login)" ]; echo $?)" "Discord opens at login as before"
   ok "$(! ls -d /tmp/cinder-*-"$(id -u)" >&2 2>/dev/null; echo $?)" "the link to the folder with the space is gone"
   own_files ;;

package)   # cinder-setup.deb is installed: its command, the notifications, and what an uninstall says about it. There is no Cinder now
   ok "$([ -f /usr/share/applications/dev.inimi.Cinder.desktop ] && [ -f /usr/share/common-licenses/GPL-3 ]; echo $?)" "the menu entry is there"
   ok "$(grep -qx 'License: GPL-3.0-or-later' /usr/share/doc/cinder-setup/copyright; echo $?)" "it names its license"
   for f in zenity notify-send brotli; do ok "$([ $f = brotli ] && python3 -c 'import brotli' 2>/dev/null || command -v $f >/dev/null; echo $?)" "$f came with it"; done
   try env -u DISPLAY -u WAYLAND_DISPLAY cinder-setup; ends 1 "without a desktop cinder-setup stops"
   says "--window needs zenity and a desktop session (Linux)"
   ok "$([ ! -e "$cinder" ]; echo $?)" "it installed nothing"
   try sh /t/www/dl/four/install.sh --uninstall; ends 0 "an uninstall with nothing to do"
   says "belongs to the package cinder-setup. To remove that too: sudo apt remove cinder-setup" ;;

no-glibc)  # Alpine: Discord's app can't run there, and the installer says so before it changes anything
   try local_release --yes; ends 1 "the installer stops"
   ok "$(grep -qi 'glibc' $t/said && grep -qi 'musl' $t/said; echo $?)" "it says that Discord needs glibc and this system has musl: $(grep -v '^  log: ' $t/said | grep . | tail -n 2 | tr '\n' ' ')"
   ok "$([ ! -e "$app" ] && [ ! -e "$cinder" ]; echo $?)" "nothing was installed" ;;

*) echo "steps.sh: unknown step $1" >&2; exit 2 ;;
esac
[ $fail = 0 ]
