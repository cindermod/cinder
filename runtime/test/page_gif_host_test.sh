#!/bin/sh
# ui/page_gif_host.cpp's test (test/page_gif_host_test.cpp). Run from runtime/: sh test/page_gif_host_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-page-gif-host-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -pthread -I. -Ithird_party/json test/page_gif_host_test.cpp ui/page_gif_host.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
