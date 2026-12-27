#!/bin/sh
# Links Phoenix opens on Linux, platform/linux/link_hook.cpp (test/linux_link_hook_test.cpp), without Phoenix.
# Run from runtime/: sh test/linux_link_hook_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-linux-link-hook-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include \
  test/linux_link_hook_test.cpp platform/linux/link_hook.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
