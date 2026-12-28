#!/bin/sh
# openContextMenu's answer (test/nav_menu_open_test.cpp), without Phoenix.
# Run from runtime/:
#   sh test/nav_menu_open_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-nav-menu-open-test.$$
# Most of the file is dropped by the linker, with what it calls.
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Ithird_party/minhook/include -Iplatform/linux/include \
    test/nav_menu_open_test.cpp platform/linux/win32.cpp -ldl -o "$out"
if "$out" without && "$out" with; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
