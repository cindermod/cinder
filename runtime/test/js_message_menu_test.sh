#!/bin/sh
# test/js_message_menu_test.cpp: core/js_message_menu.h, when an open message menu asks the JS
# plugins again. Run from runtime/: sh test/js_message_menu_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-js-message-menu-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/js_message_menu_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
