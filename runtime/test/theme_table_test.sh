#!/bin/sh
# ui/theme_table.h: the colour table behind a theme handle (test/theme_table_test.cpp).
# Run from runtime/: sh test/theme_table_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-table-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -Wno-attributes -pthread -I. -Iplatform/linux/include \
    test/theme_table_test.cpp platform/linux/win32.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
