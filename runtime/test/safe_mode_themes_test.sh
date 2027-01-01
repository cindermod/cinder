#!/bin/sh
# test/safe_mode_themes_test.cpp: no theme is drawn in a start with plugins and themes off. Run from runtime/:
#   sh test/safe_mode_themes_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-safe-themes-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include test/safe_mode_themes_test.cpp \
    platform/linux/platform_linux.cpp ui/theme_assets.cpp ui/theme_lottie.cpp core/zip_read.cpp platform/linux/win32.cpp -o "$dir/test"
"$dir/test" "$dir/data"
