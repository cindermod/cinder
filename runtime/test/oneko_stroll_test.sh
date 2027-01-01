#!/bin/sh
# plugins/oneko/stroll.h's test (test/oneko_stroll_test.cpp). Run from runtime/: sh test/oneko_stroll_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-oneko-stroll-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. test/oneko_stroll_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
