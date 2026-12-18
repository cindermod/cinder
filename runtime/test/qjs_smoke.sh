#!/bin/sh
# Linux counterpart of qjs_smoke.cmd: builds out/qjs_smoke against the QuickJS objects build.sh
# made (out/qjs) and runs it, so every built plugin is loaded in Cinder's real JS engine.
# Run build.sh first.
set -eu
cd "$(dirname "$0")/.."
[ -f out/qjs/quickjs.o ] || { echo "run build.sh first" >&2; exit 2; }
${CXX:-g++} -O1 -std=c++20 -w -Ithird_party/quickjs test/qjs_smoke.cpp \
  out/qjs/quickjs.o out/qjs/libregexp.o out/qjs/libunicode.o out/qjs/dtoa.o -lm -lpthread -o out/qjs_smoke
exec out/qjs_smoke .
