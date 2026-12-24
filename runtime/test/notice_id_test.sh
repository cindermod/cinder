#!/bin/sh
# test/notice_id_test.cpp: which ids noticeShow and noticeClear take (core/notice_id.h).
# Run from runtime/: sh test/notice_id_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-notice-id-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/notice_id_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
