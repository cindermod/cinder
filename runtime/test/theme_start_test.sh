#!/bin/sh
# ui/themes.cpp at a start: an enabled theme is used whichever comes first (test/theme_start_test.cpp).
# Run from runtime/: sh test/theme_start_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-start-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -Wno-attributes -pthread -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/theme_start_test.cpp platform/linux/win32.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
