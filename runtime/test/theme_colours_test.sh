#!/bin/sh
# test/theme_colours_test.cpp: the colours of the theme on screen for plugins. Run from runtime/:
#   sh test/theme_colours_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-theme-colours-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include test/theme_colours_test.cpp \
    ui/theme_assets.cpp ui/theme_lottie.cpp core/zip_read.cpp platform/linux/win32.cpp -ldl -o "$dir/test"
"$dir/test"
