#!/bin/sh
# Enter in the command picker, ui/composer.cpp (test/composer_picker_test.cpp), without Phoenix.
# Run from runtime/: sh test/composer_picker_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-picker-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include \
  test/composer_picker_test.cpp ui/composer.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
