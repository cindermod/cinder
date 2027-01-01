#!/bin/sh
# A theme's boost animations on their way to Discord's player (test/theme_boost_test.cpp), on Linux. Run from runtime/:
#   sh test/theme_boost_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-boost-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -w $SAN_FLAGS -pthread -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include \
    test/theme_boost_test.cpp core/asset_overrides.cpp platform/linux/win32.cpp -ldl -o "$out"
if timeout 60 "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
