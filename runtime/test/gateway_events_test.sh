#!/bin/sh
# core/gateway_events.cpp (test/gateway_events_test.cpp). Run from runtime/: sh test/gateway_events_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-gateway-events-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Ithird_party/json test/gateway_events_test.cpp core/gateway_events.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
