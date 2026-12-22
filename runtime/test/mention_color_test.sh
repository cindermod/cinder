#!/bin/sh
# core/mention_color.h and core/header_color.h: the colours of user mentions and of role headers, and what
# plugins/messageLogger/render.cpp learns them from.
# Run from runtime/: sh test/mention_color_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-mention-color-test.$$
. test/sanitize.inc
bad=0
for t in mention_color header_color header_paint; do
    ${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -Wno-attributes -pthread -I. -Iplatform/linux/include \
        -Ithird_party/json -Ithird_party/minhook/include \
        test/${t}_test.cpp -o "$out"
    "$out" || bad=1
    rm -f "$out"
done
exit $bad
