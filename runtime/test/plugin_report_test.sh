#!/bin/sh
# test/plugin_report_test.cpp: what a plugin needs that Cinder does not have, as C++ keeps it (core/plugin_report.h).
# Run from runtime/: sh test/plugin_report_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-plugin-report-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/plugin_report_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
