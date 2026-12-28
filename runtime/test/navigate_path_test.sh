#!/bin/sh
# core/navigate_path.h's test (test/navigate_path_test.cpp): what a plugin may open inside the client.
# Run from runtime/: sh test/navigate_path_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-navigate-path-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/navigate_path_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
