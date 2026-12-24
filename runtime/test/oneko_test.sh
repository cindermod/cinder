#!/bin/sh
# plugins/oneko/cat.h's and runner.h's test (test/oneko_test.cpp). Run from runtime/: sh test/oneko_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-oneko-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. test/oneko_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
