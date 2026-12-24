#!/bin/sh
# core/rest_hold.h: which REST requests wait for the plugins (test/rest_hold_test.cpp).
# Run from runtime/: sh test/rest_hold_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-rest_hold_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I.  test/rest_hold_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
