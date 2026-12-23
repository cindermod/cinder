#!/bin/sh
# core/identify_state.h: what an IDENTIFY asks for (test/identify_state_test.cpp).
# Run from runtime/: sh test/identify_state_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-identify_state_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Ithird_party/json test/identify_state_test.cpp  -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
