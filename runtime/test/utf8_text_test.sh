#!/bin/sh
# test/utf8_text_test.cpp: core/utf8_text.h, text cut and repaired before it goes to
# Phoenix. Run from runtime/: sh test/utf8_text_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-utf8-text-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/utf8_text_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
