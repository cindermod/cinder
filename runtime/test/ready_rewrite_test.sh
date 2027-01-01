#!/bin/sh
# Builds and runs ready_rewrite_test.cpp (Linux) with the QuickJS objects and the plugins of the runtime build: how long the
# rewrite of a big account's READY takes. Run the build first. sh test/ready_rewrite_test.sh ['{"overwrites":25}']
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
[ -f out/qjs/quickjs.o ] || { echo "run the runtime build first (out/qjs/quickjs.o is missing)" >&2; exit 2; }
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
# shellcheck disable=SC2086
${CXX:-g++} -O2 -std=c++20 -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json -isystem third_party/quickjs test/ready_rewrite_test.cpp \
  out/qjs/quickjs.o out/qjs/libregexp.o out/qjs/libunicode.o out/qjs/dtoa.o -lm -lpthread -o out/ready_rewrite_test
exec out/ready_rewrite_test . "$@"
