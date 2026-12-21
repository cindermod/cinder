#!/bin/bash
# Sign a packaged app (tools/ios_package.py) with your own certificate and provisioning profile.
#   ./sign-app.sh <App.app> <bundle id> [identity]
# Run it in a logged-in session: over plain SSH the login keychain is not available to codesign.
set -euo pipefail
app=$1 id=$2 identity=${3:-Apple Development}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
profile= expired=
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
for p in "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles/"*.mobileprovision; do
    security cms -D -i "$p" -o "$work/p.plist" 2>/dev/null || continue
    appid=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:application-identifier' "$work/p.plist")
    [ "${appid#*.}" = "$id" ] || continue
    until=$(plutil -extract ExpirationDate raw -o - "$work/p.plist")
    [[ "$until" > "$now" ]] || { expired=$until; continue; }
    profile=$p
    break
done
[ -n "$profile" ] || { echo "no provisioning profile for $id${expired:+: the one here ran out on $expired}. Make a new one in Xcode." >&2; exit 1; }
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")" = "$id" ] || { echo "bundle id mismatch" >&2; exit 1; }
team=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.developer.team-identifier' "$work/p.plist")
cat > "$work/ent.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>application-identifier</key><string>$appid</string>
<key>com.apple.developer.team-identifier</key><string>$team</string>
<key>get-task-allow</key><true/>
<key>keychain-access-groups</key><array><string>$appid</string></array>
</dict></plist>
PLIST
cp "$profile" "$app/embedded.mobileprovision"
for f in "$app"/Frameworks/*; do codesign --force --sign "$identity" --timestamp=none "$f"; done
codesign --force --sign "$identity" --timestamp=none --entitlements "$work/ent.plist" "$app"
codesign --verify --deep --strict "$app"
echo "signed $id"
