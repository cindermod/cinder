#!/bin/sh
# platform/linux/keys.cpp on X11 with a pretend libxcb (test/x11_windows_test.cpp, test/fake_libxcb.c): the pointer and
# the focus on Discord's windows. Run from runtime/: sh test/x11_windows_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in Linux-x86_64) ;; *) echo "SKIP: x86-64 Linux only"; exit 0 ;; esac
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-x11-windows-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
MH=third_party/minhook
# shellcheck disable=SC2086
${CC:-cc} -O1 -g -Wall -shared -fPIC $SAN_FLAGS test/fake_libxcb.c -o "$dir/libxcb.so.1"
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -I$MH/include \
  test/x11_windows_test.cpp platform/linux/keys.cpp platform/linux/layout_keys.cpp platform/linux/minhook.cpp platform/linux/win32.cpp \
  -w -x c++ $MH/src/trampoline.c $MH/src/hde/hde64.c -x none -pthread -ldl -o "$dir/test"
LD_LIBRARY_PATH="$dir" "$dir/test"
LD_LIBRARY_PATH="$dir" "$dir/test" none
