#!/bin/sh
# A theme's sounds in place of Discord's (test/theme_sounds_test.cpp), without Phoenix. Run from runtime/:
#   sh test/theme_sounds_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-theme-sounds-test.$$
. test/sanitize.inc
rc=0
for maps in "" -DCINDER_TEST_WINDOWS_MAPS; do
    # shellcheck disable=SC2086
    ${CXX:-c++} $maps -std=c++20 -O1 -g -w $SAN_FLAGS -pthread -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include \
        test/theme_sounds_test.cpp ui/theme_assets.cpp core/zip_read.cpp platform/linux/win32.cpp -ldl -o "$out"
    timeout 60 "$out" || rc=$?
done
rm -f "$out"
exit $rc
