#!/bin/sh
# What a missing function switches off (ui/page_parts.h, test/page_parts_test.cpp). Run from runtime/: sh test/page_parts_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-page-parts-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. test/page_parts_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
