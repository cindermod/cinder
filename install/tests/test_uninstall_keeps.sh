#!/bin/sh
# --uninstall when something of the user's or of Discord's cannot be put back: the record, the backups
# and the script stay, the message says what is left to do, and a second try finishes. For real, in
# made-up homes, a few seconds. run_sh.sh runs it; alone:  sh install/tests/test_uninstall_keeps.sh
set -u
script=$(cd "$(dirname "$0")/.." && pwd)/install.sh
tmp=$(mktemp -d) && tmp=$(cd "$tmp" && pwd -P) || exit 2
trap 'chmod -R u+w "$tmp"; rm -rf "$tmp"' EXIT
fail=0
ok() { if [ "$1" = 0 ]; then printf 'ok    %s\n' "$2"; else printf 'FAIL  %s\n' "$2"; fail=$((fail + 1)); fi; }
says() { tr -s ' \n' ' ' <"$tmp/out" | grep -qF -- "$1"; ok $? "$case: says \"$1\""; }

if [ "$(uname -s)" = Linux ]; then
   # a Replace install whose own `discord` was the user's; linux.py is a stand-in that does nothing
   home_with() {
      h=$tmp/$1; d=$h/.local/share/cinder; cmd=$h/.local/bin/discord; bak=$d/backup/bin/discord
      mkdir -p "$h/.local/bin" "$d/app/patcher" "$d/backup/bin"
      printf 'version=0.8.1+old\nmode=replace\n' >"$d/install.conf"
      cp "$script" "$d/install.sh"
      : >"$d/app/patcher/linux.py"
      printf '#!/bin/sh\n# cinder-install\n' >"$cmd"
      printf "#!/bin/sh\n# the user's own\n" >"$bak"
      printf 'restore\t%s\t%s\nremove\t%s\tcinder-install\n' "$bak" "$cmd" "$cmd" >"$d/installer-undo"
   }
   uninstall() { env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$h" CINDER_TEST_HOME="$h" sh "$1" --uninstall --yes >"$tmp/out" 2>&1; }
   kept() { [ -s "$d/installer-undo" ] && [ -f "$d/install.sh" ] && [ -f "$d/install.conf" ]; ok $? "$case: the record and the script stay"; }
   finished() { rm -rf "$d/app"; uninstall "$d/install.sh"; [ ! -e "$d" ] && [ "$(sed -n 2p "$cmd" 2>/dev/null)" = "$1" ]; ok $? "$case: the second try finishes, nothing is left"; }

   if [ "$(id -u)" != 0 ]; then
      case="read-only folder"; home_with ro; chmod a-w "$h/.local/bin"
      uninstall "$script"; kept; [ -f "$bak" ]; ok $? "$case: the backup stays"
      says "could not remove $cmd: check that its folder is writable"; says 'Then run this again: sh ~/".local/share/cinder/install.sh" --uninstall'
      chmod u+w "$h/.local/bin"; finished "# the user's own"
   fi
   case="a file in the way"; home_with way; printf '#!/bin/sh\n# newer\n' >"$cmd"
   uninstall "$script"; kept; [ -f "$bak" ] && [ "$(sed -n 2p "$cmd")" = "# newer" ]; ok $? "$case: both files stay"
   says "something else is at $cmd now: move it away to get your own back, or delete $bak to keep it"
   rm "$bak"; finished "# newer"

   case="a missing backup"; home_with gone; rm "$bak"
   uninstall "$script"; kept
   says "$cmd was yours before Cinder, but its backup is gone ($bak): put it back yourself"
   printf '#!/bin/sh\n# put back\n' >"$cmd"; finished "# put back"

   case="nothing wrong"; home_with fine; uninstall "$script"
   [ "$(sed -n 2p "$cmd")" = "# the user's own" ] && [ ! -e "$d/installer-undo" ] && [ ! -e "$d/install.sh" ]; ok $? "$case: back, and the script is gone"
fi

# macOS: Cinder.app's own uninstall does the restoring (CinderInstaller.swift, mac_takeover.py). When it
# fails, or the app is gone with things still to give back, the step fails and nothing after it runs.
sed '$d' "$script" >"$tmp/lib.sh"
mac() {   # HOME: mac_uninstall alone, with the app that is (or is not) there
   sh -c '. "$1"; os=macos home=$2 state_dir="$2/Library/Application Support/Cinder" purge=1 dry_run= verbose= log=$3; mac_uninstall' \
      sh "$tmp/lib.sh" "$1" "$tmp/log" >"$tmp/out" 2>&1
}
h=$tmp/mac; s="$h/Library/Application Support/Cinder"; ui=$h/Applications/Cinder.app/Contents/MacOS/CinderUI
mkdir -p "$s" "$(dirname "$ui")"
printf '#!/bin/sh\necho "Cinder is still installed: ..."\nexit 1\n' >"$ui"; chmod +x "$ui"
case="macOS, the app could not restore"; mac "$h"; [ $? != 0 ]; ok $? "$case: the uninstall stops"; says "Cinder is still installed"
rm "$ui"; printf '{\n  "enabled": false,\n  "url_prev": null\n}' >"$s/takeover.json"
case="macOS, the app is gone"; mac "$h"; [ $? != 0 ] && [ -f "$s/takeover.json" ]; ok $? "$case: the uninstall stops, the record stays"; says "Install Cinder again"
printf '{\n  "enabled": false\n}' >"$s/takeover.json"
case="macOS, nothing left to give back"; mac "$h"; ok $? "$case: it goes on"
echo "$fail failed"
[ "$fail" = 0 ]
