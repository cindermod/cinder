#!/bin/sh
# core/seh.h's fault guard on Linux (test/seh_test.cpp): real faults inside SEH_TRY, caught. Built
# at -O2 with -Werror=clobbered, as the guards in the runtime must build. Run from runtime/:
#   sh test/seh_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-seh-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O2 -g -Wall -Wextra $SAN_FLAGS -Werror=clobbered -Wno-attributes -pthread -I. -Iplatform/linux/include \
    test/seh_test.cpp platform/linux/win32.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
