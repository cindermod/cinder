#!/bin/sh
# platform/linux/a11y_text.cpp: screen readers get texts without Cinder's invisible marks (test/a11y_text_test.cpp). Run from runtime/: sh test/a11y_text_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-a11y-text-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/a11y_text_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
