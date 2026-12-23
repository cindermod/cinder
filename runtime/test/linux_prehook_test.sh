#!/bin/sh
# platform/linux/prehook.cpp and the native plugins that are built for Linux but whose functions nothing
# finds there yet (test/linux_prehook_test.cpp), without Phoenix.
# Run from runtime/: sh test/linux_prehook_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-linux-prehook-test.$$
. test/sanitize.inc
MH=third_party/minhook
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -I$MH/include -Ithird_party/json \
  test/linux_prehook_test.cpp platform/linux/prehook.cpp platform/linux/minhook.cpp platform/linux/win32.cpp core/plugins.cpp \
  plugins/imageLink/native.cpp plugins/noUnblockToJump/native.cpp plugins/alwaysTrust/native.cpp \
  plugins/noTypingAnimation/native.cpp plugins/noSystemBadge/native.cpp \
  -w -x c++ $MH/src/trampoline.c $MH/src/hde/hde64.c -x none -pthread -o "$out"
rc=0
"$out" || rc=1
"$out" none || rc=1
rm -f "$out"
exit $rc
