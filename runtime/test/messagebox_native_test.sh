#!/bin/sh
# The message box's text on Linux, ui/ui_inject.cpp (test/messagebox_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/messagebox_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-messagebox-native-test.$$
. test/sanitize.inc
trap 'rm -f "$out"' EXIT
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wno-unused-function -Wno-unused-variable $SAN_FLAGS -I. -Iplatform/linux/include \
  -Ithird_party/minhook/include -Ithird_party/json test/messagebox_native_test.cpp -o "$out" -pthread
"$out"
