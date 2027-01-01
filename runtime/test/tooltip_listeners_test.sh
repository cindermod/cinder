#!/bin/sh
# The listeners tooltips need on Linux (test/tooltip_listeners_test.cpp): which list each goes into, and when it
# speaks.
# Run from runtime/: sh test/tooltip_listeners_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-tooltip-listeners-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/tooltip_listeners_test.cpp platform/linux/win32.cpp -w -pthread -o "$out"
rc=0
"$out" || rc=1
rm -f "$out"
exit $rc
