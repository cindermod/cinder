#!/bin/sh
# plugins/messageLogger/render.cpp's test on Linux (test/render_lines_test.cpp): deleted text drawn
# red, name and code colours. Run from runtime/: sh test/render_lines_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-render-lines-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/render_lines_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
