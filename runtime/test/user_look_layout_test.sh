#!/bin/sh
# ui/user_look_layout.h's test (test/user_look_layout_test.cpp): what Cinder writes into Discord's avatar
# and name elements. Run from runtime/: sh test/user_look_layout_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-user-look-layout-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/user_look_layout_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
