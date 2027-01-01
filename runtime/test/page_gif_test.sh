#!/bin/sh
# ui/page_gif.cpp's test (test/page_gif_test.cpp). Run from runtime/: sh test/page_gif_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-page-gif-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -pthread -I. -Ithird_party/json test/page_gif_test.cpp ui/page_gif.cpp ui/gif_frames.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
