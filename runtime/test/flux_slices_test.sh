#!/bin/sh
# core/flux_slices.h's test (test/flux_slices_test.cpp): a big gateway event cut into slices for the
# JS thread and put back together. Run from runtime/: sh test/flux_slices_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-flux-slices-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/flux_slices_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
