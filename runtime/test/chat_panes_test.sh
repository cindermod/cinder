#!/bin/sh
# ui/chat_panes.h: which chat pane is the one in use (test/chat_panes_test.cpp).
# Run from runtime/: sh test/chat_panes_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-chat-panes-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. test/chat_panes_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
