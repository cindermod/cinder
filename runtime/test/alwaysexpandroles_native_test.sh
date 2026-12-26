#!/bin/sh
# AlwaysExpandRoles' native side on Linux (test/alwaysexpandroles_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/alwaysexpandroles_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-aer-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/alwaysexpandroles_native_test.cpp plugins/alwaysExpandRoles/native.cpp core/plugins.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
