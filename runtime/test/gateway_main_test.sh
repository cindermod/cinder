#!/bin/sh
# core/gateway_main.h's test: which websocket is the main gateway. Run from runtime/: sh test/gateway_main_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-gateway-main-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/gateway_main_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
