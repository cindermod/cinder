#!/bin/sh
# The account panel's right-click layer, ui/ui_inject.cpp and ui/click_actions.cpp
# (test/accountpanel_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/accountpanel_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-ap-native-test.$$
. test/sanitize.inc
flags="-std=c++20 -O1 -g -Wall -Wno-unused-function -Wno-unused-variable $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json"
trap 'rm -f "$out" "$out.o"' EXIT
${CXX:-c++} $flags -DACCOUNTPANEL_CLICKS -c test/accountpanel_native_test.cpp -o "$out.o"
${CXX:-c++} $flags test/accountpanel_native_test.cpp "$out.o" -o "$out" -pthread
"$out"
