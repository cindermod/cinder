#!/bin/sh
# core/rich_span.h's test (test/rich_span_test.cpp), without Phoenix. Run from runtime/:
#   sh test/rich_span_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-rich-span-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Werror $SAN_FLAGS -I. test/rich_span_test.cpp -o "$out"
rc=0
"$out" || rc=1
rm -f "$out"
exit $rc
