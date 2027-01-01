#!/bin/sh
# What ui/themes.cpp makes of the theme files in test/theme_cases.json (test/theme_cases_test.cpp), on Linux. Run from runtime/:
#   sh test/theme_cases_test.sh            compares with the list
#   sh test/theme_cases_test.sh --print    prints what each case gives now, as one JSON list
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-cases-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -w $SAN_FLAGS -pthread -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include \
    test/theme_cases_test.cpp ui/theme_assets.cpp ui/theme_lottie.cpp core/zip_read.cpp platform/linux/win32.cpp -ldl -o "$out"
if timeout 60 "$out" .. "$@"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
