#!/bin/sh
# What people have in their themes folder (test/theme_files_test.cpp), without Phoenix, on Linux. Run from runtime/:
#   sh test/theme_files_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-files-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -w $SAN_FLAGS -pthread -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include \
    test/theme_files_test.cpp ui/theme_assets.cpp ui/theme_lottie.cpp core/zip_read.cpp platform/linux/win32.cpp -ldl -o "$out"
if timeout 60 "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
