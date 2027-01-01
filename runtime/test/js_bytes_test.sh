#!/bin/sh
# Builds and runs js_bytes_test.cpp (Linux) with the QuickJS objects of the runtime build. Run the build first.
# Run from runtime/: sh test/js_bytes_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
[ -f out/qjs/quickjs.o ] || { echo "run the runtime build first (out/qjs/quickjs.o is missing)" >&2; exit 2; }
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/quickjs test/js_bytes_test.cpp \
  out/qjs/quickjs.o out/qjs/libregexp.o out/qjs/libunicode.o out/qjs/dtoa.o -lm -lpthread -o out/js_bytes_test
# the TextDecoder of js/cinder.js, as it is there
sed -n '/globalThis.TextDecoder = class/,/^        };/p' js/cinder.js > out/text_decoder.js
grep -q 'decode(buf)' out/text_decoder.js || { echo "js/cinder.js: TextDecoder not found" >&2; exit 2; }
exec out/js_bytes_test out/text_decoder.js
