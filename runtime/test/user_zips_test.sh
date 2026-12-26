#!/bin/sh
# test/user_zips_test.cpp: core/zip_read.cpp and core/user_zips.h, a plugin in a zip.
# Run from runtime/: sh test/user_zips_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-user-zips-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/user_zips_test.cpp core/zip_read.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
