#!/bin/sh
# test/guarded_test.cpp: core/guarded.h, copies out of memory that may not be there. Run from runtime/:
#   sh test/guarded_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-guarded-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O2 -g -Wall -Wextra $SAN_FLAGS -Werror=clobbered -Wno-attributes -pthread -I. -Iplatform/linux/include \
    test/guarded_test.cpp platform/linux/win32.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
