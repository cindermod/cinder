#!/bin/sh
# platform/linux/layout_keys.cpp's test (test/layout_keys_test.cpp): which keys are Backspace in a keyboard
# layout, and what its number row types.
# Run from runtime/: sh test/layout_keys_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "SKIP: Linux only"; exit 0; }
out=${TMPDIR:-/tmp}/cinder-layout-keys-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/layout_keys_test.cpp platform/linux/layout_keys.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
