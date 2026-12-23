#!/bin/sh
# The reply and edit of a plugin keybind, ui/click_actions.cpp (test/click_keys_native_test.cpp), without
# Phoenix. Run from runtime/: sh test/click_keys_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-click-keys-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
  test/click_keys_native_test.cpp ui/click_actions.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
