#!/bin/sh
# Keys and clicks on Linux, platform/linux/input.cpp (test/linux_input_test.cpp), without Phoenix.
# Run from runtime/: sh test/linux_input_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-linux-input-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include \
  test/linux_input_test.cpp platform/linux/input.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
