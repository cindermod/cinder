#!/bin/sh
# test/plugin_authors_test.cpp: core/plugin_authors.h, the Discord ids of a plugin's authors. Run from runtime/: sh test/plugin_authors_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-plugin-authors-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/plugin_authors_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
