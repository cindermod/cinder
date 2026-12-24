#!/bin/sh
# The author name's colour, ui/message_header.cpp and ui/name_contrast.h
# (test/authorcolor_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/authorcolor_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-ac-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/authorcolor_native_test.cpp ui/message_header.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
