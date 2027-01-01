#!/bin/sh
# core/rest_sent.h: how long a request's body stays (test/rest_sent_test.cpp).
# Run from runtime/: sh test/rest_sent_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-rest_sent_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I.  test/rest_sent_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
