#!/bin/sh
# ui/modal_options.h's test (test/modal_options_test.cpp): Cinder's windows are opened with Phoenix's default
# options. Run from runtime/: sh test/modal_options_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-modal-options-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/modal_options_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
