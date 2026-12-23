#!/bin/sh
# core/broken.cpp's test (test/broken_test.cpp), without Phoenix. Run from runtime/: sh test/broken_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-broken-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -ffunction-sections -Wl,--gc-sections $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/broken_test.cpp core/broken.cpp core/settings.cpp core/plugins.cpp core/symbols.cpp core/health.cpp platform/linux/platform_linux.cpp -pthread -o "$dir/broken_test"
mkdir "$dir/data"
"$dir/broken_test" "$dir/data"
mkdir "$dir/safe"
CINDER_SAFE=1 "$dir/broken_test" "$dir/safe"
