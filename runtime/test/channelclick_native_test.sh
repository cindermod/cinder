#!/bin/sh
# The channel row's click hook, ui/channel_click.cpp (test/channelclick_native_test.cpp), without
# Phoenix. Run from runtime/: sh test/channelclick_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-cc-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include \
  test/channelclick_native_test.cpp ui/channel_click.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
