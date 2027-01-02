#!/bin/sh
# core/volume_limit.h's test (test/volume_limit_test.cpp): no volume over 200 leaves in a settings
# request. Run from runtime/: sh test/volume_limit_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-volume-limit-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/volume_limit_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
