#!/bin/sh
# ui/hover_colors.h's test (test/hover_colors_test.cpp): which plugin elements the UI thread recolours
# under the mouse. Run from runtime/: sh test/hover_colors_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-hover-colors-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/hover_colors_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
