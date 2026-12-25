#!/bin/sh
# Text at names on Linux, ui/message_header.cpp, ui/member_row.cpp and ui/dm_row.cpp
# (test/names_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/names_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-names-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wno-format $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/names_native_test.cpp ui/message_header.cpp ui/member_row.cpp ui/dm_row.cpp core/smolstr.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
