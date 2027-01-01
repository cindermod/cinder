#!/bin/sh
# test/user_pick_test.cpp: a plugin from a repository, or out of a zip with several.
# Run from runtime/: sh test/user_pick_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-user-pick-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/user_pick_test.cpp core/zip_read.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
