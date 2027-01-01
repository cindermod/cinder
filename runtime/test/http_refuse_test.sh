#!/bin/sh
# core/http_refuse.h: a refused message makes no request (test/http_refuse_test.cpp).
# Run from runtime/: sh test/http_refuse_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-http_refuse_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I.  test/http_refuse_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
