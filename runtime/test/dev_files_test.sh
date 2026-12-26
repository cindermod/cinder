#!/bin/sh
# test/dev_files_test.cpp: core/dev_files.h, files for the authors of plugins.
# Run from runtime/: sh test/dev_files_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-dev-files-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/dev_files_test.cpp core/zip_read.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
