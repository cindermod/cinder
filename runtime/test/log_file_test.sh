#!/bin/sh
# test/log_file_test.cpp: core/log_file.h, which files are written as a log. It makes links, only in a folder of its own.
# Run from runtime/: sh test/log_file_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
work=$(mktemp -d "${TMPDIR:-/tmp}/cinder-log-file.XXXXXX")
mkdir "$work/files"
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/log_file_test.cpp -o "$work/test"
if "$work/test" "$work/files"; then rc=0; else rc=$?; fi
# find never follows a link, and this folder is the one made above.
[ -n "$work" ] && [ -d "$work/files" ] && find "$work" -depth -delete
exit $rc
