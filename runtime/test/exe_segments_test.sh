#!/bin/sh
# platform/linux/win32.cpp's image segments (test/exe_segments_test.cpp), Linux only. Linked with
# 2 MiB segment alignment so the test's own image has unmapped gaps between its segments, as
# Phoenix's has. Run from runtime/: sh test/exe_segments_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-exe-segments-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -Wno-attributes -pthread -I. -Iplatform/linux/include \
    -Wl,-z,max-page-size=0x200000 -Wl,-z,separate-code test/exe_segments_test.cpp platform/linux/win32.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
