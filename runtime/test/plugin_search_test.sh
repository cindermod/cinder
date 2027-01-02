#!/bin/sh
# ui/plugin_search.h's test (test/plugin_search_test.cpp): which plugins the search
# on the Plugins page shows, and in what order. Run from runtime/: sh test/plugin_search_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-plugin-search-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/plugin_search_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
