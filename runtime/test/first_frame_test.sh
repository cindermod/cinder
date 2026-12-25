#!/bin/sh
# Builds and runs test/first_frame_test.cpp (core/loading_quotes.cpp, core/asset_overrides.cpp) on Linux.
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-first-frame-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/first_frame_test.cpp core/loading_quotes.cpp core/asset_overrides.cpp platform/linux/win32.cpp -ldl -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
