#!/bin/sh
# core/ready_watch.h's missed and partial READY checks (test/ready_watch_test.cpp).
# Run from runtime/: sh test/ready_watch_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-ready_watch_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I.  test/ready_watch_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
