#!/bin/sh
# core/notice_turns.h's checks (test/notice_turns_test.cpp).
# Run from runtime/: sh test/notice_turns_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-notice_turns_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I.  test/notice_turns_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
