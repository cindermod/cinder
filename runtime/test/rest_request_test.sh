#!/bin/sh
# platform/linux/rest_request.h (test/rest_request_test.cpp). Run from runtime/: sh test/rest_request_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-rest-request-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/rest_request_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
