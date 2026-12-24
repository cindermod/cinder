#!/bin/sh
# core/typing_runs.h's test (test/typing_runs_test.cpp). Run from runtime/: sh test/typing_runs_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-typing-runs-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/typing_runs_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
