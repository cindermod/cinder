#!/bin/sh
# The setting about Discord's staff pages after another account signed in (core/settings_entry.cpp, test/settings_staff_test.cpp).
# Run from runtime/: sh test/settings_staff_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ "$(uname)" = Linux ] || { echo "SKIP: needs the Linux windows.h stand-in"; exit 0; }
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-settings-staff-test.$$
${CXX:-c++} -std=c++20 -O1 -g $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/settings_staff_test.cpp core/settings_entry.cpp platform/linux/win32.cpp -pthread -o "$out"
rc=0
"$out" || rc=1
"$out" keep || rc=1
rm -f "$out"
exit $rc
