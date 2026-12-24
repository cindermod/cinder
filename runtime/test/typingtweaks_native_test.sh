#!/bin/sh
# When plugins/typingTweaks/native.cpp hooks SmolStr::new (test/typingtweaks_native_test.cpp). Run from runtime/:
#   sh test/typingtweaks_native_test.sh
set -e
cd "$(dirname "$0")/.."
[ "$(uname)" = Linux ] || { echo "SKIP: needs the Linux windows.h stand-in"; exit 0; }
out=${TMPDIR:-/tmp}/cinder-typingtweaks-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include \
  test/typingtweaks_native_test.cpp plugins/typingTweaks/native.cpp platform/linux/win32.cpp -pthread -o "$out"
rc=0
for mode in off on missing; do echo "-- $mode"; "$out" "$mode" || rc=1; done
rm -f "$out"
exit $rc
