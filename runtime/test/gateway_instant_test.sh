#!/bin/sh
# Instant delivery of injected gateway events: core/vpcore.cpp's own code, cut out of it, against a pretend gateway
# task (test/gateway_instant_test.cpp). Run from runtime/: sh test/gateway_instant_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in Linux-x86_64) ;; *) echo "SKIP: x86-64 Linux only"; exit 0 ;; esac
out=${TMPDIR:-/tmp}/cinder-gateway-instant-test.$$
mkdir -p "$out"
trap 'rm -rf "$out"' EXIT
sed -n '/^using on_message_t = /,/^#if !defined(_WIN32) && !defined(__APPLE__)/p' core/vpcore.cpp | sed '$d' > "$out/instant.inc"
grep -q 'on_message_hook' "$out/instant.inc" || { echo "FAIL: core/vpcore.cpp's injection code wasn't found"; exit 1; }
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O2 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -I"$out" test/gateway_instant_test.cpp platform/linux/win32.cpp -pthread -ldl -o "$out/t"
"$out/t"
