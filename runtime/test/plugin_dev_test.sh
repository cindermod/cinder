#!/bin/sh
# test/plugin_dev_test.cpp: user plugins loaded again while Discord runs (CINDER_PLUGIN_DEV, core/js.cpp),
# with everything of libcinder.so but Discord. Linux only, after build.sh. Run from runtime/: sh test/plugin_dev_test.sh.
set -eu
cd "$(dirname "$0")/.."
[ -f out/obj/core_js.cpp.o ] || { echo "run build.sh first (out/obj is missing)" >&2; exit 2; }
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
objs=""
for o in out/obj/*.o; do case $o in out/obj/core_js.cpp.o) ;; *) objs="$objs $o" ;; esac; done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# shellcheck disable=SC2086
${CXX:-g++} -std=c++20 -O1 -g -w -pthread $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json -Ithird_party/quickjs \
  test/plugin_dev_test.cpp $objs out/qjs/*.o -ldl -lm -o "$tmp/test"
rc=0
for mode in on off dir safe; do
  mkdir "$tmp/$mode"
  dev=""; jsdir=""; safe=""
  [ $mode != on ] || dev=1
  [ $mode != safe ] || { dev=1; safe=1; }
  [ $mode != dir ] || jsdir="$tmp/$mode"
  ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}" CINDER_DATA_DIR="$tmp/$mode" CINDER_PLUGIN_DEV=$dev CINDER_SAFE=$safe CINDER_JS_DIR="$jsdir" \
    timeout 60 "$tmp/test" "$tmp/$mode" $mode || { rc=1; [ -z "${KEEP_LOG:-}" ] || cp -r "$tmp/$mode" "$KEEP_LOG"; }
done
exit $rc
