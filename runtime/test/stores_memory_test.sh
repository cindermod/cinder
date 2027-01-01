#!/bin/sh
# Builds and runs stores_memory_test.cpp (Linux) with the QuickJS objects of the runtime build: how much memory the
# plugin stores take after days of events. Run the build first. Run from runtime/: sh test/stores_memory_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
[ -f out/qjs/quickjs.o ] || { echo "run the runtime build first (out/qjs/quickjs.o is missing)" >&2; exit 2; }
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/quickjs test/stores_memory_test.cpp \
  out/qjs/quickjs.o out/qjs/libregexp.o out/qjs/libunicode.o out/qjs/dtoa.o -lm -lpthread -o out/stores_memory_test
exec out/stores_memory_test .
