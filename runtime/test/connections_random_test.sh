#!/bin/sh
# core/connections.h in random orders of events (test/connections_random_test.cpp). Run from runtime/: sh test/connections_random_test.sh [runs]
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-connections-random-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Ithird_party/json test/connections_random_test.cpp -o "$out"
if "$out" "$@"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
