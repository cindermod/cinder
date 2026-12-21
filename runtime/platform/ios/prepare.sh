#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -d ../../tools/node_modules/esbuild ] || [ ! -d ../../tools/node_modules/hermes-compiler ]; then
    (cd ../../tools && npm ci --ignore-scripts --no-fund --no-audit)
fi
node bundle.mjs
# jsi.h must be the one Discord was built with: React Native 0.86.0 in 359.0. See the README.
if [ ! -f vendor/jsi/jsi.h ]; then
    curl -fsSL https://registry.npmjs.org/react-native/-/react-native-0.86.0.tgz -o rn.tgz
    [ "$(openssl dgst -sha512 -binary rn.tgz | base64 | tr -d '\n')" = "17ALh/dd6AO4pgOVmOO5Axll5PbErEo3XFyLokyzW6usyi+OShIEPwUW26wLPlhVifgSOIfECCH0WN+0IqtJ1w==" ] || { echo "react-native package hash mismatch" >&2; rm -f rn.tgz; exit 1; }
    mkdir -p vendor/jsi
    tar -xzf rn.tgz -C vendor/jsi --strip-components 4 package/ReactCommon/jsi/jsi/jsi.h package/ReactCommon/jsi/jsi/jsi-inl.h package/ReactCommon/jsi/jsi/jsi.cpp package/ReactCommon/jsi/jsi/instrumentation.h
    rm rn.tgz
fi
mkdir -p Generated/Assets.xcassets/AppIcon.appiconset
echo '{"info":{"author":"xcode","version":1}}' > Generated/Assets.xcassets/Contents.json
echo '{"images":[{"filename":"Icon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' > Generated/Assets.xcassets/AppIcon.appiconset/Contents.json
swift icon.swift
xcodegen generate
