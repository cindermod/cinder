#!/bin/bash
# Builds the macOS installer: installer/out/mac/CinderInstaller.dmg (and .zip), holding
# "Cinder Installer.app", which carries Cinder.app (the frozen launcher + libcinder.dylib).
#
#   bash runtime/platform/mac/build.sh        # first: runtime/out/mac/libcinder.dylib
#   PYTHON=~/venv/bin/python bash installer/mac/build.sh
#
# Steps: compile CinderInstaller.swift (the installer window, also the launcher's dialogs as
# CinderUI), draw the icon, freeze launcher/cinder_mac.py with the map finders into Cinder.app
# (PyInstaller, arm64), add libcinder.dylib and CinderUI, ad-hoc sign, wrap in the installer app,
# ad-hoc sign that, then hdiutil / ditto. Needs: Xcode command line tools (swiftc), a Python
# with numpy, capstone, truststore and pyinstaller.
set -euo pipefail
cd "$(dirname "$0")/../.."
REPO=$PWD
PY=${PYTHON:-python3}
OUT=$REPO/installer/out/mac
DYLIB=$REPO/runtime/out/mac/libcinder.dylib
[ -f "$DYLIB" ] || { echo "missing $DYLIB: run runtime/platform/mac/build.sh first" >&2; exit 1; }
"$PY" -c "import numpy, capstone, truststore, PyInstaller" || { echo "$PY needs numpy, capstone, truststore and pyinstaller" >&2; exit 1; }

# X.Y.Z+hash from the commit titles (tools/version.py --full: CINDER_BUILD_HASH when set, else the
# commit, with -dirty for uncommitted changes, which tools/release.py refuses to release). A tree that
# is not a git checkout of the commit (e.g. a git archive copy) needs CINDER_VERSION and
# CINDER_BUILD_HASH set by whoever made it.
VERSION=$("$PY" "$REPO/tools/version.py" --full) || VERSION="0.0.0"
rm -rf "$OUT"
mkdir -p "$OUT"

echo "== CinderUI (installer window / launcher dialogs)"
swiftc -O -swift-version 5 -target arm64-apple-macos13.0 -o "$OUT/CinderUI" installer/mac/CinderInstaller.swift \
    -framework AppKit 2>&1 | grep -v "warning:" || true
[ -x "$OUT/CinderUI" ] || { echo "swiftc failed" >&2; exit 1; }

echo "== icon"
"$OUT/CinderUI" --render-icon "$OUT/icon_1024.png"
ICONSET=$OUT/cinder.iconset
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
    sips -z $s $s "$OUT/icon_1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$OUT/icon_1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$OUT/cinder.icns"

echo "== Cinder.app (PyInstaller)"
PYI=$OUT/pyi
mkdir -p "$PYI"
# The fields a map may have (tools/mapshape.py reads them from Cinder's source, which isn't in the app)
"$PY" -c "import sys; sys.path.insert(0, 'tools'); import mapshape; print('\n'.join(sorted(mapshape.runtime_names())))" > "$PYI/map-names.txt"
HIDDEN=(--hidden-import buildinfo --hidden-import mac_symbols --hidden-import macho --hidden-import native_anchors
        --hidden-import mac_takeover --hidden-import cinder_symbols --hidden-import progress_text
        --hidden-import mapapply --hidden-import map_pubkey --hidden-import ed25519 --hidden-import net --hidden-import truststore
        --hidden-import own_map --hidden-import mapshape)
DATA=(--add-data "$PYI/map-names.txt:patcher")
# (the launcher hashes these: buildinfo.MAC_FINDERS, cinder_mac.MAP_RULES)
for f in mac_symbols.py macho.py native_anchors.py mac_ui_symbols.py cinder_symbols.py mapapply.py map_pubkey.py ed25519.py; do
    DATA+=(--add-data "$REPO/patcher/$f:patcher")
done
HIDDEN+=(--hidden-import mac_ui_symbols)
"$PY" -m PyInstaller --noconfirm --clean --log-level WARN --windowed --name Cinder --target-arch arm64 \
    --osx-bundle-identifier dev.inimi.cinder --icon "$OUT/cinder.icns" \
    --distpath "$PYI/dist" --workpath "$PYI/build" --specpath "$PYI" \
    --paths "$REPO/patcher" --paths "$REPO/launcher" --paths "$REPO/tools" "${HIDDEN[@]}" "${DATA[@]}" \
    --exclude-module tkinter --exclude-module matplotlib \
    "$REPO/launcher/cinder_mac.py"
APP=$OUT/Cinder.app
ditto "$PYI/dist/Cinder.app" "$APP"
cp "$DYLIB" "$APP/Contents/Resources/libcinder.dylib"
cp "$OUT/CinderUI" "$APP/Contents/MacOS/CinderUI"
echo "$VERSION" > "$APP/Contents/Resources/version.txt"      # a patch map can ask for a newer Cinder (mapapply.py)
"$PY" "$REPO/installer/licenses.py" "$APP/Contents/Resources"    # before signing
P=$APP/Contents/Info.plist
plutil -replace CFBundleName -string Cinder "$P"
plutil -replace CFBundleDisplayName -string Cinder "$P"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$P"
plutil -replace CFBundleVersion -string "$VERSION" "$P"
plutil -replace LSMinimumSystemVersion -string 13.0 "$P"
plutil -replace NSHumanReadableCopyright -string "Cinder: plugins for Discord's new desktop app" "$P"
# Cinder Link: the discord:// handler ("Open Cinder when Discord opens"). The CinderUI binary again;
# its bundle id makes it hand the URL to Cinder.app and quit. No Dock icon (LSUIElement).
LINK="$APP/Contents/Helpers/Cinder Link.app"
mkdir -p "$LINK/Contents/MacOS" "$LINK/Contents/Resources"
cp "$OUT/CinderUI" "$LINK/Contents/MacOS/CinderLink"
cp "$OUT/cinder.icns" "$LINK/Contents/Resources/cinder.icns"
cat > "$LINK/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>CinderLink</string>
  <key>CFBundleIdentifier</key><string>dev.inimi.cinder.link</string>
  <key>CFBundleName</key><string>Cinder Link</string>
  <key>CFBundleIconFile</key><string>cinder.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>Discord link</string>
    <key>CFBundleURLSchemes</key><array><string>discord</string></array>
  </dict></array>
</dict></plist>
EOF
codesign --force --sign - "$LINK"
codesign --force --deep --sign - "$APP"

echo "== Cinder Installer.app"
INST="$OUT/Cinder Installer.app"
mkdir -p "$INST/Contents/MacOS" "$INST/Contents/Resources"
cp "$OUT/CinderUI" "$INST/Contents/MacOS/CinderInstaller"
cp "$OUT/cinder.icns" "$INST/Contents/Resources/cinder.icns"
ditto "$APP" "$INST/Contents/Resources/Cinder.app"
cat > "$INST/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>CinderInstaller</string>
  <key>CFBundleIdentifier</key><string>dev.inimi.cinder.installer</string>
  <key>CFBundleName</key><string>Cinder Installer</string>
  <key>CFBundleDisplayName</key><string>Cinder Installer</string>
  <key>CFBundleIconFile</key><string>cinder.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
EOF
codesign --force --deep --sign - "$INST"
codesign --verify --deep --strict "$INST"

echo "== packages"
STAGE=$OUT/dmg
mkdir -p "$STAGE"
ditto "$INST" "$STAGE/Cinder Installer.app"
hdiutil create -quiet -volname "Cinder Installer" -srcfolder "$STAGE" -ov -format UDZO "$OUT/CinderInstaller.dmg"
(cd "$OUT" && ditto -c -k --keepParent "Cinder Installer.app" CinderInstaller.zip)
rm -rf "$STAGE" "$ICONSET"
ls -la "$OUT/CinderInstaller.dmg" "$OUT/CinderInstaller.zip"
echo "built $OUT/CinderInstaller.dmg (version $VERSION)"
