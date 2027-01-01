#!/bin/sh
# A theme's boost animations (test/theme_lottie_test.cpp), on Linux. Run from runtime/:
#   sh test/theme_lottie_test.sh
# With files as arguments it only says for each of them whether a theme could have it.
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-lottie-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -w $SAN_FLAGS -pthread -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include \
    test/theme_lottie_test.cpp ui/theme_lottie.cpp ui/theme_assets.cpp core/zip_read.cpp platform/linux/win32.cpp -ldl -o "$out"
if timeout 60 "$out" "$@"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
