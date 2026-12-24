#!/bin/sh
# core/smolstr.cpp's test (test/smolstr_test.cpp), without Phoenix. Run from runtime/:
#   sh test/smolstr_test.sh
set -e
cd "$(dirname "$0")/.."
[ "$(uname)" = Linux ] || { echo "SKIP: needs the Linux windows.h stand-in"; exit 0; }
out=${TMPDIR:-/tmp}/cinder-smolstr-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g $SAN_FLAGS -I. -Ithird_party/minhook/include -Iplatform/linux/include \
  test/smolstr_test.cpp core/smolstr.cpp -pthread -o "$out"
rc=0
for map in - m a ma; do "$out" "$map" || rc=1; done
rm -f "$out"
exit $rc
