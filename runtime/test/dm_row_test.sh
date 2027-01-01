#!/bin/sh
# ui/dm_row.cpp: the plugins' text on the names of DMs (test/dm_row_test.cpp). Run from runtime/: sh test/dm_row_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-dm-row-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/dm_row_test.cpp -o "$out"
if "$out" && "$out" view; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
