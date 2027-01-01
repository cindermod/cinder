#!/bin/sh
# ui/modal.cpp against a pretend Phoenix (test/modal_panes_test.cpp): which views and windows
# it asks for. Run from runtime/: sh test/modal_panes_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ "$(uname)" = Linux ] || { echo "SKIP: needs the Linux windows.h stand-in"; exit 0; }
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-modal-panes-test.$$
${CXX:-c++} -std=c++20 -O1 -g $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/modal_panes_test.cpp ui/modal.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
