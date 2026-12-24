#!/bin/sh
# platform/win_arm64/gateway_frame.h: what the ARM64 send hook does with a frame. Run from runtime/: sh test/gateway_frame_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-gateway-frame-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/gateway_frame_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
