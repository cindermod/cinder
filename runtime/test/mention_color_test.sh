#!/bin/sh
# core/mention_color.h: the colour of user mentions (test/mention_color_test.cpp).
# Run from runtime/: sh test/mention_color_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-mention-color-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -Wno-attributes -pthread -I. -Iplatform/linux/include \
    test/mention_color_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
