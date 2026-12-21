#!/bin/sh
# ui/pane_list.h: the chat pane a message click goes to (test/pane_list_test.cpp).
# Run from runtime/: sh test/pane_list_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-pane-list-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/pane_list_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
