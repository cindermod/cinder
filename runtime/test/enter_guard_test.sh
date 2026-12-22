#!/bin/sh
# core/enter_guard.h's test (test/enter_guard_test.cpp): what stays in the message box while JavaScript
# gives no answer. Run from runtime/: sh test/enter_guard_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-enter-guard-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/enter_guard_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
