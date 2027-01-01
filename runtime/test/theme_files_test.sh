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
made=$(mktemp -d)
trap 'rm -rf "$out" "$made"' EXIT
python3 tools/example-theme.py "$made" >/dev/null
if timeout 60 "$out" "$made/Embers.ctheme"; then rc=0; else rc=$?; fi
exit $rc
