#!/bin/sh
# NoUnblockToJump's answer (plugins/noUnblockToJump/check.h, test/nounblocktojump_check_test.cpp). Run from runtime/: sh test/nounblocktojump_check_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-nutj-check-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/nounblocktojump_check_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
