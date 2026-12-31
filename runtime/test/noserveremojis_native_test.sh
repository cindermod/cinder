#!/bin/sh
# NoServerEmojis' native side with core/plugins.cpp (test/noserveremojis_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/noserveremojis_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-noserveremojis-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/noserveremojis_native_test.cpp plugins/noServerEmojis/native.cpp core/plugins.cpp platform/linux/win32.cpp -pthread -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
