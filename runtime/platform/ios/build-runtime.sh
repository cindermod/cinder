#!/bin/bash
# Build the unsigned device framework. Signing is the responsibility of the embedding app.
set -euo pipefail
cd "$(dirname "$0")"
./prepare.sh
xcodebuild -project Cinder.xcodeproj -scheme Cinder -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$PWD/build/release" \
  CODE_SIGNING_ALLOWED=NO build
python3 ../../../tools/stage_runtime.py ios arm64 \
  build/release/Build/Products/Release-iphoneos/CinderRuntime.framework/CinderRuntime
