#!/bin/sh
# ui/key_settle.h: the settle deadline for keybind commands after a jump (test/key_settle_test.cpp).
# Run from runtime/: sh test/key_settle_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-key-settle-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/key_settle_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
