#!/bin/sh
# ui/nav_menus.cpp's openers on Linux (test/nav_opens_test.cpp): a plugin's own menu and a user's profile, handed
# to stand-ins for Phoenix's functions that take the arguments where Phoenix's do.
# Run from runtime/: sh test/nav_opens_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-nav-opens-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/nav_opens_test.cpp platform/linux/win32.cpp -w -pthread -o "$out"
rc=0
for build in known none other; do "$out" $build || rc=1; done
rm -f "$out"
exit $rc
