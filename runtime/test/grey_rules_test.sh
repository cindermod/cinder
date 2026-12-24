#!/bin/sh
# ui/grey_rules.h's test (test/grey_rules_test.cpp): which pictures of a deleted message
# lose their colours. Run from runtime/: sh test/grey_rules_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-grey-rules-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/grey_rules_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
