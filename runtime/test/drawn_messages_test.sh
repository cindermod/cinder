#!/bin/sh
# core/drawn_messages.h's test (test/drawn_messages_test.cpp): which messages were drawn last, on Linux.
# Run from runtime/: sh test/drawn_messages_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-drawn-messages-test.$$
. test/sanitize.inc
${CXX:-g++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/drawn_messages_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
