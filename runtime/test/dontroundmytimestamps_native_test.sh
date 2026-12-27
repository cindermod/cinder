#!/bin/sh
# DontRoundMyTimestamps' native side on Linux (test/dontroundmytimestamps_native_test.cpp), without Phoenix.
# Run from runtime/: sh test/dontroundmytimestamps_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-drt-native-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/dontroundmytimestamps_native_test.cpp plugins/dontRoundMyTimestamps/native.cpp core/plugins.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
