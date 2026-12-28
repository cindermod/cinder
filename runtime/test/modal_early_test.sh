#!/bin/sh
# ui/modal.cpp on Linux without a window (test/modal_early_test.cpp): what happens to a request that waits in vain.
# Run from runtime/: sh test/modal_early_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-modal-early-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/modal_early_test.cpp platform/linux/win32.cpp -w -pthread -o "$out"
rc=0
"$out" || rc=1
rm -f "$out"
exit $rc
