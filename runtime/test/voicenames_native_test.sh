#!/bin/sh
# The names in a voice channel's list, ui/role_colors.cpp (test/voicenames_native_test.cpp), without
# Phoenix. Run from runtime/: sh test/voicenames_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-voice-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/voicenames_native_test.cpp ui/role_colors.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
