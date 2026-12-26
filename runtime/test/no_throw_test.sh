#!/bin/sh
# An exception nothing caught ends its piece of work, not Discord (test/no_throw_test.cpp). Linux only. Run from runtime/:
#   sh test/no_throw_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-no-throw-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -Wno-attributes -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/no_throw_test.cpp platform/linux/win32.cpp platform/linux/platform_linux.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
