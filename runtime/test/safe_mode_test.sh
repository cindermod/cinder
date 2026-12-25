#!/bin/sh
# test/safe_mode_test.cpp: a start with plugins and themes off (core/safe_mode.h), without Phoenix. Run from runtime/:
#   sh test/safe_mode_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-safe-mode-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include test/safe_mode_test.cpp platform/linux/safe_mode.cpp core/broken.cpp \
    core/settings.cpp core/plugins.cpp core/symbols.cpp platform/linux/platform_linux.cpp -o "$dir/test"
for value in -unset "" 0 1 asked crashed; do
    rm -rf "$dir/data"; mkdir "$dir/data"
    "$dir/test" "$dir/data" "$value"
done
