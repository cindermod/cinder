#!/bin/sh
# test/json_parts_test.cpp: core/json_parts.h, how the parts of a READY that plugins changed get into
# its text. Run from runtime/: sh test/json_parts_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-json-parts-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/json_parts_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
