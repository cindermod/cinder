#!/bin/sh
# core/file_writer.cpp (test/file_writer_test.cpp), with a slow and a full disk, on Linux. Run from runtime/:
#   sh test/file_writer_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-file-writer-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -I. test/file_writer_test.cpp core/file_writer.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
