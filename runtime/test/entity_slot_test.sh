#!/bin/sh
# ui/entity_slot.h's test (test/entity_slot_test.cpp): which of App's entity slots hold an entity, on Linux.
# Run from runtime/: sh test/entity_slot_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-entity-slot-test.$$
. test/sanitize.inc
${CXX:-g++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/entity_slot_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
