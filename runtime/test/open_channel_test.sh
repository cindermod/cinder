#!/bin/sh
# platform/linux/open_channel.cpp: which channel is open, read from what Phoenix writes to its store (test/open_channel_test.cpp). Run from runtime/: sh test/open_channel_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-open-channel-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/open_channel_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
