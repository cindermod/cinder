#!/bin/sh
# ui/modal_queue.h's test (test/modal_queue_test.cpp): modal requests keep their order while opens
# wait for the Workspace handle. Run from runtime/: sh test/modal_queue_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-modal-queue-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/modal_queue_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
