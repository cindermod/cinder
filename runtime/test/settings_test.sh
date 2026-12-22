#!/bin/sh
# core/settings.cpp's test (test/settings_test.cpp), without Phoenix, on Linux. Run from runtime/:
#   sh test/settings_test.sh [dir]   (dir: a new or empty folder; the test works in one of its own inside it,
#                                     by default in the temporary folder)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-settings-test.$$
# Only the platform's file functions are used: the rest of the platform file (clipboard, spawn, ...)
# is dropped by the linker, with what it calls.
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/settings_test.cpp core/settings.cpp platform/linux/platform_linux.cpp -o "$out"
if "$out" "$@"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
