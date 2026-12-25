#!/bin/sh
# platform/linux/keys.cpp with the system's libwayland-client (test/wayland_keys_test.cpp): keys held on a Wayland
# keyboard, also when it goes away with one down. Run from runtime/: sh test/wayland_keys_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in Linux-x86_64) ;; *) echo "SKIP: x86-64 Linux only"; exit 0 ;; esac
out=${TMPDIR:-/tmp}/cinder-wayland-keys-test.$$
. test/sanitize.inc
MH=third_party/minhook
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -I$MH/include \
  test/wayland_keys_test.cpp platform/linux/keys.cpp platform/linux/layout_keys.cpp platform/linux/minhook.cpp platform/linux/win32.cpp \
  -w -x c++ $MH/src/trampoline.c $MH/src/hde/hde64.c -x none -pthread -ldl -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
