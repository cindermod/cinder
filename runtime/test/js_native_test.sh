#!/bin/sh
# test/js_native_test.cpp: core/js.cpp's calls from Phoenix's threads, linked with the objects of the last
# Linux build (run runtime/build.sh first). Run from runtime/: sh test/js_native_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "skipped: links the Linux build's objects"; exit 0; }
. test/built.inc
# They are compiled with the sanitizers of that build: link with them too.
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"   # (it ends with JS running)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/cinder-js-native.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
# shellcheck disable=SC2086
${CXX:-g++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json test/js_native_test.cpp $BUILT_OBJS -ldl -lm -o "$tmp/test"
"$tmp/test" "$tmp/data"
