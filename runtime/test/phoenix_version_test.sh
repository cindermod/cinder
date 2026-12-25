#!/bin/sh
# The version of the Phoenix that Cinder runs in (core/phoenix_version.h, test/phoenix_version_test.cpp). Run from runtime/: sh test/phoenix_version_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-phoenix-version-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall -pthread -I. test/phoenix_version_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
