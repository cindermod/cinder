#!/bin/sh
# ui/redraw_plan.h's test (test/redraw_plan_test.cpp): what each frame redraws for
# Cinder's requests on Linux. Run from runtime/: sh test/redraw_plan_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-redraw-plan-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/redraw_plan_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
