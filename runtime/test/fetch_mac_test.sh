#!/bin/bash
# test/fetch_mac_test.mm: which redirects fetch follows on macOS. Needs no network. Run from anywhere:
#   bash runtime/test/fetch_mac_test.sh [ADDRESS...]
set -e
# (CI runs every script in this folder, also on Linux)
[ "$(uname)" = Darwin ] || { echo "fetch_mac_test: skipped, Mac only"; exit 0; }
cd "$(dirname "$0")/.."
out=$(mktemp "${TMPDIR:-/tmp}/cinder-fetch-mac.XXXXXX")
trap 'rm -f "$out"' EXIT
clang++ -std=c++20 -O1 -fobjc-arc -arch arm64 -mmacosx-version-min=13.0 -Wall -I. test/fetch_mac_test.mm -framework Foundation -o "$out"
"$out" "$@"
