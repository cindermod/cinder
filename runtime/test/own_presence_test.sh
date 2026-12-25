#!/bin/sh
# Cinder's own presence update: core/own_presence.h, and core/gateway_out.cpp with a pretend websocket library
# (test/own_presence_test.cpp). Run from runtime/: sh test/own_presence_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in Linux-x86_64) ;; *) echo "SKIP: x86-64 Linux only"; exit 0 ;; esac
out=${TMPDIR:-/tmp}/cinder-own-presence-test.$$
trap 'rm -f "$out"' EXIT
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include test/own_presence_test.cpp core/gateway_out.cpp platform/linux/win32.cpp -pthread -ldl -o "$out"
"$out" 0x18
"$out" -9223372036854775808
"$out"
