#!/bin/sh
# test/stand_ins_test.cpp: core/stand_ins.h, the parts of Vencord that a plugin imports and Cinder lacks.
# Run from runtime/: sh test/stand_ins_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-stand-ins-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/stand_ins_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
