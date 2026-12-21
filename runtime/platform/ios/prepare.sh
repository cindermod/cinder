#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -d ../../tools/node_modules/esbuild ]; then
    (cd ../../tools && npm ci --ignore-scripts --no-fund --no-audit)
fi
node bundle.mjs
mkdir -p Generated/Assets.xcassets/AppIcon.appiconset
echo '{"info":{"author":"xcode","version":1}}' > Generated/Assets.xcassets/Contents.json
echo '{"images":[{"filename":"Icon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' > Generated/Assets.xcassets/AppIcon.appiconset/Contents.json
swift icon.swift
xcodegen generate
