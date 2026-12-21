#!/bin/bash
# Check Cinder against the real Phoenix framework without a phone, account or network.
#   ./run.sh <unpacked Discord.app> <simulator udid>
# It copies Phoenix from a Discord app you already have, marks the copy as a simulator build and runs
# main.m with it. The copy stays in build/phoenix. Apple silicon only. Run ./prepare.sh first.
set -euo pipefail
app=$1 udid=$2 id=dev.inimi.CinderPhoenixHost
cd "$(dirname "$0")/.."
work=$PWD/build/phoenix host=$PWD/build/phoenix/Host.app
rm -rf "$host" && mkdir -p "$host/Frameworks"
xcodebuild -project Cinder.xcodeproj -scheme CinderLoader -configuration Release -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$work/dd" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO build > "$work/build.log" 2>&1 || { grep error: "$work/build.log"; exit 1; }
cp -R "$work"/dd/Build/Products/Release-iphonesimulator/{CinderLoader,CinderRuntime}.framework "$host/Frameworks/"
for f in PhoenixFatClient MuxCore RiveRuntime; do
    cp -R "$app/Frameworks/$f.framework" "$host/Frameworks/"
    d=$host/Frameworks/$f.framework
    chmod -R u+w "$d" && rm -rf "$d/SC_Info" "$d/_CodeSignature"
    vtool -set-build-version iossim 16.0 27.0 -replace -output "$d/$f" "$app/Frameworks/$f.framework/$f" 2>/dev/null
done
xcrun -sdk iphonesimulator clang -arch arm64 -mios-simulator-version-min=16.0 -fobjc-arc -framework UIKit -framework Foundation \
    -framework CoreGraphics -framework QuartzCore -F"$host/Frameworks" -framework CinderLoader -Wl,-rpath,@executable_path/Frameworks -o "$host/Host" PhoenixHost/main.m
cat > "$host/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleExecutable</key><string>Host</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict>
<key>UIApplicationSupportsMultipleScenes</key><false/>
<key>UISceneConfigurations</key><dict><key>UIWindowSceneSessionRoleApplication</key><array><dict>
<key>UISceneConfigurationName</key><string>Default Configuration</string>
<key>UISceneDelegateClassName</key><string>LibdiscordHost.SceneDelegate</string>
</dict></array></dict></dict>
</dict></plist>
PLIST
for f in "$host"/Frameworks/*; do codesign -f -s - "$f" 2>/dev/null; done
codesign -f -s - "$host" 2>/dev/null
xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" >/dev/null
xcrun simctl uninstall "$udid" $id
xcrun simctl install "$udid" "$host"
xcrun simctl spawn "$udid" defaults write $id Cinder.iOS.welcomeSeen -bool YES
run() { xcrun simctl launch --console-pty "$udid" $id "$@" 2>/dev/null | tr -d '\r' | grep -aE '^(ok|FAIL|crashing|  )' || true; }
run | tee "$work/result.txt"
# Two crashes in a row with Cinder in place: on, left out, on.
for expected in "messages-ready draft-ready settings-ready messages" "messages-skipped settings-skipped" "messages-ready draft-ready settings-ready messages"; do
    line=$(run -crash YES)
    if [ "$line" = "crashing with $expected" ]; then echo "ok   $line"; else echo "FAIL $line, expected $expected"; fi
done | tee -a "$work/result.txt"
[ "$(grep -c '^ok' "$work/result.txt")" = 16 ] && ! grep -q '^FAIL' "$work/result.txt"
