#!/bin/sh
# Linux and macOS counterpart of qjs_smoke.cmd: builds out/qjs_smoke against the QuickJS objects
# the runtime build made (Linux build.sh: out/qjs, g++; macOS platform/mac/build.sh: out/mac/qjs,
# clang++) and runs it, so every built plugin is loaded in Cinder's real JS engine.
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
fi
[ -f "$qjs/quickjs.o" ] || { echo "run the runtime build first ($qjs/quickjs.o is missing)" >&2; exit 2; }
# shellcheck disable=SC2086
$cxx -O1 -std=c++20 -w -Ithird_party/quickjs test/qjs_smoke.cpp \
  "$qjs/quickjs.o" "$qjs/libregexp.o" "$qjs/libunicode.o" "$qjs/dtoa.o" $libs -o out/qjs_smoke
exec out/qjs_smoke .
