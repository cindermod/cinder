#!/bin/sh
# The texts Cinder keeps for Phoenix, ui/text_pool.h (test/text_pool_test.cpp).
# Run from runtime/: sh test/text_pool_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-text-pool-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/text_pool_test.cpp -o "$out" -pthread
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
