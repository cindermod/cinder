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
# Unpacks Discord's gateway messages. Only the half that decompresses goes into Cinder; the tests also use the other.
if [ ! -f vendor/zstd/lib/zstd.h ]; then
    curl -fsSL https://github.com/facebook/zstd/releases/download/v1.6.0/zstd-1.6.0.tar.gz -o zstd.tgz
    [ "$(openssl dgst -sha256 -r zstd.tgz | cut -d ' ' -f 1)" = 2ba599ae2a257976278e7e71e998433a387bfd18aa7b78678229fd5d84f5e9b8 ] || { echo "zstd package hash mismatch" >&2; rm -f zstd.tgz; exit 1; }
    mkdir -p vendor/zstd
    tar -xzf zstd.tgz -C vendor/zstd --strip-components 1 zstd-1.6.0/LICENSE zstd-1.6.0/lib/zstd.h zstd-1.6.0/lib/zstd_errors.h zstd-1.6.0/lib/zdict.h zstd-1.6.0/lib/common zstd-1.6.0/lib/decompress zstd-1.6.0/lib/compress
    rm zstd.tgz
fi
mkdir -p Generated/Assets.xcassets/AppIcon.appiconset
echo '{"info":{"author":"xcode","version":1}}' > Generated/Assets.xcassets/Contents.json
echo '{"images":[{"filename":"Icon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' > Generated/Assets.xcassets/AppIcon.appiconset/Contents.json
swift icon.swift
xcodegen generate
