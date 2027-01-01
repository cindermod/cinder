#!/bin/sh
# core/page_title.h: which window's title says what is open (test/page_title_test.cpp). Run from runtime/: sh test/page_title_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-page-title-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/page_title_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
