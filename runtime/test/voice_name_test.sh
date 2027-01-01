#!/bin/sh
# ui/role_colors.cpp: the plugins' colours for names in voice channels (test/voice_name_test.cpp). Run from runtime/: sh test/voice_name_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-voice-name-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/voice_name_test.cpp -o "$out"
if "$out" && "$out" in-place; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
