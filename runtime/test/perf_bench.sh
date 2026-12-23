#!/bin/sh
# What Cinder costs (test/perf_bench.cpp): links the objects of a finished Linux build and prints one
# line of JSON. Fails when a value is over its (generous) limit. Run the build first.
#   sh test/perf_bench.sh             this checkout's build
#   sh test/perf_bench.sh RUNTIME     another checkout's: RUNTIME is its runtime/ folder, built with its build.sh
# So before and after: build main in a worktree of its own, then
#   sh test/perf_bench.sh ../../cinder-main/runtime; sh test/perf_bench.sh
# CINDER_BENCH_SETTINGS=FILE   the settings.json to measure with (default: none, a fresh install)
# CINDER_BENCH_LIMITS=0        only print
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cd "${1:-$here/..}"
[ -f out/obj/link ] && [ -f out/libcinder.so ] || { echo "run the runtime build first ($PWD/out/libcinder.so is missing)" >&2; exit 2; }
if [ -n "${CINDER_SANITIZE:-}$(cat out/sanitize 2>/dev/null || true)" ]; then
  echo "skipped: a sanitizer build's times say nothing"
  exit 0
fi
tmp=$(mktemp -d "${TMPDIR:-/tmp}/cinder-perf.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
# The objects libcinder.so was linked from (out/obj may hold others).
objs=$(tr ' ' '\n' <out/obj/link | grep '\.o$')
# shellcheck disable=SC2086
${CXX:-g++} -std=c++20 -O2 -Wall -Wextra -pthread -I. -Iplatform/linux/include -Ithird_party/json "$here/perf_bench.cpp" $objs -ldl -lm -o "$tmp/perf_bench"
# As it is released: without the debug information.
strip --strip-unneeded -o "$tmp/lib.so" out/libcinder.so
size=$(wc -c <"$tmp/lib.so")
exports=$(nm -D --defined-only "$tmp/lib.so" | wc -l)
rc=0
"$tmp/perf_bench" "$size" "$exports" || rc=$?
[ "${CINDER_BENCH_LIMITS:-1}" = 0 ] && exit 0
exit $rc
