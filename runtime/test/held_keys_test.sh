#!/bin/sh
# platform/linux/held_keys.h's test (test/held_keys_test.cpp): which keys are held after the
# events of a Wayland keyboard. Run from runtime/: sh test/held_keys_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-held-keys-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/held_keys_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
