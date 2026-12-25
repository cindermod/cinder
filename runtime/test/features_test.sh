#!/bin/sh
# core/features.h's test (test/features_test.cpp).
# Run from runtime/: sh test/features_test.sh   (Linux, macOS)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-features_test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/features_test.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
