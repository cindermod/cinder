#!/bin/sh
# core/arm64_reasons.h: which plugins cannot run on Windows ARM64, and why. Run from runtime/: sh test/arm64_reasons_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-arm64-reasons-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/arm64_reasons_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
