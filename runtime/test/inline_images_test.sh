#!/bin/sh
# Pictures in plugins' parts and in text (core/inline_icons.cpp) without Phoenix, test/inline_images_test.cpp: their
# places, their downloads, what Phoenix is handed and when their memory goes back.
# Run from runtime/: sh test/inline_images_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-inline-images-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    -DCINDER_IMAGE_TEST_CLOCK=TestClock -include test/inline_images_test_clock.h \
    test/inline_images_test.cpp core/inline_icons.cpp ui/page_picture.cpp platform/linux/image.cpp -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
