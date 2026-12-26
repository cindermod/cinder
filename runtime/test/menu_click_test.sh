#!/bin/sh
# A click on a menu item whose action ends with a panic of Phoenix's (test/menu_click_test.cpp), without Phoenix.
# Run from runtime/: sh test/menu_click_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-menu-click-test.$$
# Most of the included file is dropped by the linker, with what it calls.
. test/sanitize.inc
rc=0
for which in MESSAGE NAV; do
    ${CXX:-c++} -std=c++20 -O1 -g -Wall -pthread $SAN_FLAGS -ffunction-sections -fdata-sections -Wl,--gc-sections -D$which \
        -I. -Ithird_party/json -Ithird_party/minhook/include -Iplatform/linux/include \
        test/menu_click_test.cpp platform/linux/win32.cpp -ldl -o "$out"
    "$out" || rc=$?
    rm -f "$out"
done
exit $rc
