#!/bin/sh
# Linux and macOS counterpart of translate_test.cmd: builds out/translate_test against the QuickJS objects
# the runtime build made (Linux build.sh: out/qjs, g++; macOS platform/mac/build.sh: out/mac/qjs,
# clang++) and runs it, so every plugin is loaded as one of the user's own.
# Run the build first.
set -eu
cd "$(dirname "$0")/.."
if [ "$(uname -s)" = Darwin ]; then
  qjs=out/mac/qjs
  cxx=${CXX:-clang++}
  libs=""
else
  qjs=out/qjs
  cxx=${CXX:-g++}
  libs="-lm -lpthread"
  # out/qjs is compiled with the sanitizers of the last build.sh run: link with them too.
  [ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
fi
. test/sanitize.inc
# The smoke test never frees its JS runtime (see the end of translate_test.cpp), so LeakSanitizer would
# report the whole heap: leak checks off here (ASAN_OPTIONS given after this still win).
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
[ -f "$qjs/quickjs.o" ] || { echo "run the runtime build first ($qjs/quickjs.o is missing)" >&2; exit 2; }
# macOS reuses its objects by stamp: they must be from the QuickJS checked out now (Linux's build.sh
# rebuilds them itself when the sources change).
[ "$qjs" = out/mac/qjs ] && { python3 tools/qjs_stamp.py current "$qjs" --ext .o || exit 2; }
# shellcheck disable=SC2086
$cxx -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/quickjs -Ithird_party/json test/translate_test.cpp core/zip_read.cpp out/gen/js_bundle.cpp \
  "$qjs/quickjs.o" "$qjs/libregexp.o" "$qjs/libunicode.o" "$qjs/dtoa.o" $libs -o out/translate_test
exec out/translate_test .
