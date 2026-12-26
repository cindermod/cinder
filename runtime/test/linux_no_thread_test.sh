#!/bin/sh
# What waits for a thread that cannot start on Linux (test/linux_no_thread_test.cpp), without Phoenix.
# Run from runtime/:
#   sh test/linux_no_thread_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-no-thread-test.$$
# Only the platform's file functions are used: the rest of the platform file (clipboard, spawn, ...)
# is dropped by the linker, with what it calls.
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/linux_no_thread_test.cpp platform/linux/platform_linux.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
