#!/bin/sh
# OverrideForumDefaults' native side with core/plugins.cpp (test/overrideforumdefaults_native_test.cpp),
# without Phoenix. Run from runtime/: sh test/overrideforumdefaults_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-ofd-native-test.$$
. test/sanitize.inc
# Twice: as on Linux, and with the check of the build that Windows has.
for gate in "" "-include windows.h -include test/windows_gate.h"; do
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS $gate -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/overrideforumdefaults_native_test.cpp plugins/overrideForumDefaults/native.cpp core/plugins.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
[ $rc = 0 ] || exit $rc
done
