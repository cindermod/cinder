#!/bin/sh
# platform/linux/over_window.cpp: what is drawn over Discord's window (test/over_window_test.cpp). Run from runtime/: sh test/over_window_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-over-window-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/over_window_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
