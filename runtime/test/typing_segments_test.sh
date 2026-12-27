#!/bin/sh
# The typing bar's parts on Linux, core/typing_segments.h (test/typing_segments_test.cpp), without
# Phoenix. Run from runtime/: sh test/typing_segments_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-ts-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/typing_segments_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
