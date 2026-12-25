#!/bin/sh
# Hover tooltips on Linux, ui/tooltip.cpp (test/tooltip_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/tooltip_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-tooltip-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/tooltip_native_test.cpp ui/tooltip.cpp platform/linux/win32.cpp -Wl,--wrap=_Z14GetTickCount64v -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
