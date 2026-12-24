#!/bin/sh
# test/error_log_test.cpp: what the log says about an error nobody caught (core/error_log.h), in Cinder's real JS engine.
# Run the runtime build first (its QuickJS objects), then from runtime/: sh test/error_log_test.sh
set -eu
cd "$(dirname "$0")/.."
if [ "$(uname -s)" = Darwin ]; then qjs=out/mac/qjs cxx=${CXX:-clang++} libs=""; else
  qjs=out/qjs cxx=${CXX:-g++} libs="-lm -lpthread"
  # out/qjs is compiled with the sanitizers of the last build.sh run: link with them too.
  [ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
fi
. test/sanitize.inc
[ -f "$qjs/quickjs.o" ] || { echo "run the runtime build first ($qjs/quickjs.o is missing)" >&2; exit 2; }
# The JS runtime is never freed, in Cinder neither: no leak check.
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
# shellcheck disable=SC2086
$cxx -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/quickjs test/error_log_test.cpp \
  "$qjs/quickjs.o" "$qjs/libregexp.o" "$qjs/libunicode.o" "$qjs/dtoa.o" $libs -o out/error_log_test
exec out/error_log_test
