#!/bin/sh
# core/http_guard.h's test (test/http_guard_test.cpp): the fallback a request call has before any
# of its JavaScript runs. Run from runtime/: sh test/http_guard_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-http-guard-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/http_guard_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
