#!/bin/sh
# Experiment overrides' logic (core/experiment_override.h, test/experiment_override_test.cpp). Run from runtime/: sh test/experiment_override_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-experiment-override-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. test/experiment_override_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
