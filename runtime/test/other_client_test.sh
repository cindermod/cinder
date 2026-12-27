#!/bin/sh
# The settings files of Vencord, Vesktop and Equibop that Cinder finds (core/other_client.h; test/other_client_test.cpp), on
# Linux. Run from runtime/: sh test/other_client_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-other-client-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -pthread -I. test/other_client_test.cpp -o "$out"
if timeout 60 "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
