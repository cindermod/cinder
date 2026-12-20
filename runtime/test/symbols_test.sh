#!/bin/sh
# core/symbols.cpp's test (test/symbols_test.cpp), without Phoenix. Run from runtime/:
#   sh test/symbols_test.sh [map.json ...]
# Maps given are also checked against the parser symbols.cpp used before.
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-symbols-test.$$
inc="-I. -Ithird_party/minhook/include -Ithird_party/json"
[ "$(uname)" = Linux ] && inc="$inc -Iplatform/linux/include"
[ "$(uname)" = Darwin ] && inc="$inc -Iplatform/mac/include"
# symbols_test.cpp before symbols.cpp: its constructor must run before symbols.cpp's initialisers.
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g $SAN_FLAGS $inc test/symbols_test.cpp core/symbols.cpp core/health.cpp -pthread -o "$out"
if "$out" "$@"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
