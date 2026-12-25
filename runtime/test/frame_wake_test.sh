#!/bin/sh
# ui/frame_wake.h's test (test/frame_wake_test.cpp): when Phoenix's UI thread is woken for what waits
# for a frame on Linux. Run from runtime/: sh test/frame_wake_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-frame-wake-test.$$
. test/sanitize.inc
${CXX:-g++} -std=c++20 -O1 -g -Wall -Wextra -Wno-attributes $SAN_FLAGS -I. -Iplatform/linux/include test/frame_wake_test.cpp platform/linux/win32.cpp -ldl -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
