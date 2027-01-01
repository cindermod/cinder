#!/bin/sh
# ReplyTimestamp's native side with core/plugins.cpp (test/replytimestamp_linux_test.cpp), without Phoenix.
# Run from runtime/: sh test/replytimestamp_linux_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-replytimestamp-linux-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/replytimestamp_linux_test.cpp plugins/replyTimestamp/native.cpp core/plugins.cpp platform/linux/win32.cpp -pthread -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
