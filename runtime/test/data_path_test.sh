#!/bin/sh
# An event's and an answer's way through the real core (test/data_path_test.cpp), on the objects of a finished
# Linux build. Run the build first. Run from anywhere: sh runtime/test/data_path_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "skipped: it links the Linux build"; exit 0; }
[ -f out/obj/link ] || { echo "run the runtime build first (out/obj/link is missing)" >&2; exit 2; }
CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)   # the objects are compiled with it
. test/sanitize.inc
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/cinder-data-path.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
objs=$(tr ' ' '\n' <out/obj/link | grep '\.o$')
# shellcheck disable=SC2086
${CXX:-g++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. -Iplatform/linux/include -Ithird_party/json test/data_path_test.cpp $objs -ldl -lm -o "$tmp/test"
timeout 60 "$tmp/test" "$tmp"
