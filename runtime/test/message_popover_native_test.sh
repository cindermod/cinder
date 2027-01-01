#!/bin/sh
# The plugins' buttons in the bar over a message (test/message_popover_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/message_popover_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-message-popover-native-test.$$
. test/sanitize.inc
flags="-std=c++20 -O1 -g -Wall -Wno-unused-function -Wno-unused-variable $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json"
trap 'rm -f "$out"' EXIT
${CXX:-c++} $flags test/message_popover_native_test.cpp -o "$out" -pthread
"$out"
