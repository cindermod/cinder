#!/bin/sh
# Builds and runs test/linux_image_test.cpp against platform/linux/image.cpp (Linux only).
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
${CXX:-g++} -O1 -std=c++20 $SAN_FLAGS -I. -Iplatform/linux/include test/linux_image_test.cpp platform/linux/image.cpp -ldl -o out/linux_image_test
exec out/linux_image_test
