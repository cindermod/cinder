#!/bin/sh
# What is left of ui/modal.cpp when one of its functions is missing (test/modal_parts_test.cpp), without Discord.
# Run from runtime/: sh test/modal_parts_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-modal-parts-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
  test/modal_parts_test.cpp platform/linux/win32.cpp -ldl -pthread -o "$out"
rc=0
"$out" || rc=$?
rm -f "$out"
exit $rc
