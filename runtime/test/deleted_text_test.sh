#!/bin/sh
# test/deleted_text_test.cpp on Linux (MessageLogger's marks in a message's text, painted and copied).
# Run from runtime/: sh test/deleted_text_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-deleted-text-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -w -pthread -ffunction-sections -Wl,--gc-sections $SAN_FLAGS \
    -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
    test/deleted_text_test.cpp plugins/messageLogger/logger.cpp core/deferred.cpp -o "$out"
if timeout 60 "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
