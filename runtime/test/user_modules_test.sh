#!/bin/sh
# test/user_modules_test.cpp: what the user plugins' files are called in the engine (core/user_modules.h).
# Run from runtime/: sh test/user_modules_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-user-modules-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/user_modules_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
