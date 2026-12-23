#!/bin/sh
# test/menu_items_test.cpp: core/menu_items.h, plugin menu items read from the JSON js/cinder.js
# makes (ui/nav_menus.cpp, core/js.cpp). Run from runtime/: sh test/menu_items_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-menu-items-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/menu_items_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
