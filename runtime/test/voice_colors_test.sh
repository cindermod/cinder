#!/bin/sh
# The colour of names in voice channels, ui/role_colors.cpp (test/voice_colors_test.cpp), without Phoenix.
# Run from runtime/: sh test/voice_colors_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-voice-colors-test.$$
. test/sanitize.inc
trap 'rm -f "$out"' EXIT
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wno-unused-function $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/voice_colors_test.cpp -o "$out" -pthread
"$out"
