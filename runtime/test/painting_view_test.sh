#!/bin/sh
# ui/painting_view.cpp's test (test/painting_view_test.cpp): which of Phoenix's views paints right now.
# Run from runtime/: sh test/painting_view_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-painting-view-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O2 -g -Wall -Wextra $SAN_FLAGS -Werror=clobbered -Wno-attributes -pthread -I. -Iplatform/linux/include \
    test/painting_view_test.cpp ui/painting_view.cpp platform/linux/win32.cpp -ldl -o "$out"
rc=0
for field in 0x2e38 0x41d0 0 0x198 0x2e3c 0x20000; do   # two real ones, none, and three that can't be it
    "$out" $field || rc=$?
done
rm -f "$out"
exit $rc
