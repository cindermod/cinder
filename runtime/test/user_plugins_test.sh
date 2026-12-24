#!/bin/sh
# test/user_plugins_test.cpp: core/user_plugins.h, which user plugins may run.
# Run from runtime/: sh test/user_plugins_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-user-plugins-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/user_plugins_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
