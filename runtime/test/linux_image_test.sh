#!/bin/sh
# Builds and runs test/linux_image_test.cpp against platform/linux/image.cpp (Linux only).
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
# image.cpp's dlopen is the test's, which can say that there is no libwebp (the second run).
o=$(mktemp "${TMPDIR:-/tmp}/cinder-image-test.XXXXXX")
trap 'rm -f "$o"' EXIT
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 $SAN_FLAGS -I. -Iplatform/linux/include -Ddlopen=test_dlopen -c platform/linux/image.cpp -o "$o"
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 $SAN_FLAGS -I. -Iplatform/linux/include test/linux_image_test.cpp -x none "$o" -ldl -o out/linux_image_test
out/linux_image_test
out/linux_image_test no-webp
