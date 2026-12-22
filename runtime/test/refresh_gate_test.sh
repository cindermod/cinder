#!/bin/sh
# ui/refresh_gate.h's test (test/refresh_gate_test.cpp): when an open modal is redrawn for what changes on
# its own. Run from runtime/: sh test/refresh_gate_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-refresh-gate-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/refresh_gate_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
