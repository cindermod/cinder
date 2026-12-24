#!/bin/sh
# core/request_opts.h: the options of a web request (test/request_opts_test.cpp).
# Run from runtime/: sh test/request_opts_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-request_opts_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I.  test/request_opts_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
