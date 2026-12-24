#!/bin/sh
# Builds and runs test/inline_images_test.cpp (pictures' places, core/inline_icons.cpp) on Linux.
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include -DCINDER_IMAGE_TEST_CLOCK=TestClock \
    -include test/inline_images_test_clock.h test/inline_images_test.cpp core/inline_icons.cpp platform/linux/image.cpp platform/linux/win32.cpp \
    -ldl -pthread -o out/inline_images_test
out/inline_images_test
