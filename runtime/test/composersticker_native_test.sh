#!/bin/sh
# The picked sticker's hook, ui/composer_sticker.cpp (test/composersticker_native_test.cpp), without
# Phoenix. Run from runtime/: sh test/composersticker_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-cs-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include \
  test/composersticker_native_test.cpp ui/composer_sticker.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
