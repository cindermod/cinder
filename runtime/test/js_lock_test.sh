#!/bin/sh
# core/js_lock.h's test (test/js_lock_test.cpp): the JS lock taken per job, a gateway rewrite let in
# during a burst of jobs, and timed waits. Run from runtime/: sh test/js_lock_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-js-lock-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -pthread -I. test/js_lock_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
