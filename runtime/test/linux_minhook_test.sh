#!/bin/sh
# platform/linux/minhook.cpp: hooks enabled directly and queued ones together (test/linux_minhook_test.cpp).
# Run from runtime/: sh test/linux_minhook_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-linux_minhook_test.$$
. test/sanitize.inc
MH=third_party/minhook
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -I$MH/include \
  test/linux_minhook_test.cpp platform/linux/minhook.cpp platform/linux/win32.cpp core/return_stub.cpp -w -x c++ $MH/src/trampoline.c $MH/src/hde/hde64.c -x none -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
