#!/bin/sh
# ui/gif_frames.cpp's test (test/gif_frames_test.cpp). Run from runtime/: sh test/gif_frames_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-gif-frames-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -pthread -I. -Ithird_party/json test/gif_frames_test.cpp  ui/gif_frames.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
