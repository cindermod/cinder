#!/bin/sh
# test/exit_test.cpp: the process must exit while core/deferred.cpp's worker waits. Run from
# runtime/: sh test/exit_test.sh. Fails if it has not exited after 10 s.
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-exit-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -I. test/exit_test.cpp core/deferred.cpp -o "$out"
if timeout 10 "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
[ $rc = 124 ] && echo "FAIL: did not exit within 10 s (hung at exit)"
exit $rc
