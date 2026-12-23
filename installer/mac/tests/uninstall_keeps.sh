#!/bin/sh
# macOS only: Uninstall removes nothing while something of Discord's cannot be given back
# (CinderInstaller.swift doUninstall). Builds the real program and runs it in a made-up home with a
# stand-in Cinder. Only the ways that must stop before anything is touched: the way that works would
# change this Mac's own Dock.   sh installer/mac/tests/uninstall_keeps.sh [CinderUI]
set -eu
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
ui=${1:-}
[ -n "$ui" ] || { ui=$tmp/CinderUI; swiftc -swift-version 5 -o "$ui" installer/mac/CinderInstaller.swift -framework AppKit 2>&1 | grep error: || true; }
h=$tmp/home; c="$h/Library/Application Support/Cinder"; app=$h/Applications/Cinder.app
mkdir -p "$c/takeover" "$c/builds" "$app/Contents/MacOS"
echo '{"enabled": true, "url_prev": "com.hnc.Discord", "login_items": {"a.plist": {}}}' >"$c/takeover.json"
echo original >"$c/takeover/a.plist"; echo '{}' >"$c/settings.json"
/usr/bin/plutil -create xml1 "$app/Contents/Info.plist"
/usr/bin/plutil -insert CFBundleShortVersionString -string test-home "$app/Contents/Info.plist"
/usr/bin/plutil -insert CFBundleIdentifier -string dev.inimi.cinder "$app/Contents/Info.plist"
printf '#!/bin/sh\necho "Dock: Discord'"'"'s tile is back"\necho "! login item a.plist: its backup is gone"\nexit 1\n' >"$app/Contents/MacOS/Cinder"
chmod +x "$app/Contents/MacOS/Cinder"
run() { CFFIXED_USER_HOME=$h HOME=$h "$ui" "$@"; }
run --status | grep -q "installed cinder: test-home" || { echo "it does not use the made-up home: stopped"; exit 2; }
before=$(cd "$h" && find . -type f | sort)
fail=0
check() {   # NAME TEXT
   rc=0; out=$(run --uninstall --yes --purge) || rc=$?
   if [ "$rc" = 1 ] && [ "$(cd "$h" && find . -type f | sort)" = "$before" ] && printf '%s' "$out" | grep -qF -- "$2"; then echo "ok    $1"
   else echo "FAIL  $1 (exit $rc): $out"; fail=1; fi
}
check "a restore that failed: everything stays" "- login item a.plist: its backup is gone"
rm "$app/Contents/MacOS/Cinder"; before=$(cd "$h" && find . -type f | sort)
check "Cinder.app incomplete, things still to give back: everything stays" "Install Cinder again"
# no record, or a broken one, but a login item that opens Cinder: something is left
mkdir -p "$h/Library/LaunchAgents"; item=$h/Library/LaunchAgents/com.discord.launcher.stable.plist
/usr/bin/plutil -create xml1 "$item"; /usr/bin/plutil -insert ProgramArguments -json "[\"/usr/bin/open\", \"-a\", \"$app\"]" "$item"
for how in missing cut; do
   if [ $how = missing ]; then rm "$c/takeover.json"; else printf '{"enabled": tr' >"$c/takeover.json"; fi
   before=$(cd "$h" && find . -type f | sort)
   check "the record is $how, Cinder.app incomplete: everything stays" "Install Cinder again"
done
# an installed Cinder from before this rule, which says all is well when it cannot read its record
printf '#!/bin/sh\nexit 0\n' >"$app/Contents/MacOS/Cinder"; chmod +x "$app/Contents/MacOS/Cinder"
before=$(cd "$h" && find . -type f | sort)
check "the login item still opens Cinder afterwards: everything stays" "still opens Cinder"
exit $fail
