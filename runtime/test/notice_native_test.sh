#!/bin/sh
# Phoenix's notice bar with two accounts, core/notice.cpp (included by test/notice_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/notice_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-notice-native-test.$$
. test/sanitize.inc
rc=0
for as in "" -DNOTICE_AS_ON_WINDOWS; do
  ${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS $as -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
    test/notice_native_test.cpp platform/linux/win32.cpp -pthread -o "$out"
  # (drawn needs an id of its own for each notice, one: only Linux looks at the id)
  for mode in "" new both unknown parts $([ -n "$as" ] || echo drawn one); do "$out" $mode || rc=$?; done
done
rm -f "$out"
exit $rc
