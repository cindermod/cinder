#!/bin/sh
# Which callers of settings_page_visible get Cinder's yes (core/settings_visible.h, test/settings_visible_test.cpp). Run from runtime/: sh test/settings_visible_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-settings-visible-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. test/settings_visible_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
