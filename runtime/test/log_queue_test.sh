#!/bin/sh
# core/log_queue.h's test (test/log_queue_test.cpp). Run from runtime/: sh test/log_queue_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-log-queue-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -pthread -I. test/log_queue_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
