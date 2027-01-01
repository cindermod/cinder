#!/bin/sh
# ui/rail_heights.cpp: the server list makes room for plugins' parts (test/rail_heights_test.cpp). Run from runtime/: sh test/rail_heights_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-rail-heights-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/rail_heights_test.cpp -o "$out"
if "$out" && "$out" direct; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
