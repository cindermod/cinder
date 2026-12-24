#!/bin/sh
# core/early_events.h (test/early_events_test.cpp). Run from runtime/: sh test/early_events_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-early-events-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/early_events_test.cpp -o "$out" -pthread
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
