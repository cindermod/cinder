#!/bin/sh
# The text on Cinder's orange card is readable (ui/card_colors.h, test/card_colors_test.cpp). Run from runtime/: sh test/card_colors_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-card-colors-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall -pthread -I. test/card_colors_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
