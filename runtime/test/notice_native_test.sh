#!/bin/sh
# Phoenix's notice bar with two accounts, core/notice.cpp (included by test/notice_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/notice_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-notice-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/notice_native_test.cpp platform/linux/win32.cpp -pthread -o "$out"
rc=0
for mode in "" new both unknown parts; do "$out" $mode || rc=$?; done
rm -f "$out"
exit $rc
