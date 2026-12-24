#!/bin/sh
# NoServerEmojis' row filter (plugins/noServerEmojis/filter.h, test/noserveremojis_filter_test.cpp). Run from runtime/: sh test/noserveremojis_filter_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-nse-filter-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/noserveremojis_filter_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
