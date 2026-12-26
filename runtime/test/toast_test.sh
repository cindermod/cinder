#!/bin/sh
# Discord's toasts, core/toast.cpp (included by test/toast_test.cpp), without Discord.
# Run from runtime/: sh test/toast_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-toast-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
  test/toast_test.cpp platform/linux/win32.cpp -ldl -pthread -o "$out"
rc=0
"$out" || rc=$?
rm -f "$out"
exit $rc
