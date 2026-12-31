#!/bin/sh
# core/menu_layout.h's test (test/menu_layout_test.cpp): where a menu item keeps its parts, by its size or
# from the map's fields. Run from runtime/: sh test/menu_layout_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-menu-layout-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/menu_layout_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
