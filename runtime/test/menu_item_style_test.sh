#!/bin/sh
# core/menu_item_style.h's test (test/menu_item_style_test.cpp): the icon and danger offsets learned from
# menus without a delete, report or reply item. Run from runtime/: sh test/menu_item_style_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-menu-item-style-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/menu_item_style_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
