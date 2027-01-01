#!/bin/sh
# Hover tooltips on Linux (ui/tooltip.cpp, test/tooltip_native_test.cpp): when a bubble shows, where, what hides it,
# and that nothing runs while the mouse rests elsewhere.
# Run from runtime/: sh test/tooltip_native_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-tooltip-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json \
  test/tooltip_native_test.cpp platform/linux/win32.cpp -w -pthread -o "$out"
rc=0
for mode in hover input none lists keys frames; do "$out" $mode || rc=1; done
rm -f "$out"
exit $rc
