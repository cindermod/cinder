#!/bin/sh
# The picked sticker's hook, ui/composer_sticker.cpp (test/composersticker_native_test.cpp), without
# Phoenix. Run from runtime/: sh test/composersticker_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-cs-native-test.$$
. test/sanitize.inc
rc=0
for way in -DCINDER_TEST_CHECKED_BUILDS ""; do   # as on Windows, then as on Linux
  ${CXX:-c++} -std=c++20 -O1 -g -Wall $way $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include \
    test/composersticker_native_test.cpp ui/composer_sticker.cpp -o "$out"
  "$out" || rc=$?
done
rm -f "$out"
exit $rc
