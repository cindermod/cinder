#!/bin/sh
# Replies and edits from a keybind on Linux, ui/click_actions.cpp (test/linux_key_commands_test.cpp),
# without Phoenix.
# Run from runtime/: sh test/linux_key_commands_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-linux-key-commands-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wno-unused-function $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/linux_key_commands_test.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
