#!/bin/sh
# platform/linux/keys.cpp with the real hooks (platform/linux/minhook.cpp) on stand-ins for
# libwayland-client, libxcb and libxkbcommon (test/linux_keys_libs.c), as Phoenix on Wayland and on X11.
# Run from runtime/: sh test/linux_keys_test.sh   (Linux x64)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-linux-keys-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
MH=third_party/minhook
${CC:-cc} -O2 -fPIC -shared -DWAYLAND test/linux_keys_libs.c -o "$dir/libwayland-client.so.0"
${CC:-cc} -O2 -fPIC -shared -DXCB test/linux_keys_libs.c -o "$dir/libxcb.so.1"
${CC:-cc} -O2 -fPIC -shared -DXKB test/linux_keys_libs.c -o "$dir/libxkbcommon.so.0"
# (the disassembler reads code unaligned on purpose)
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS ${SAN_FLAGS:+-fno-sanitize=alignment} -I. -Iplatform/linux/include -I$MH/include \
  test/linux_keys_test.cpp platform/linux/keys.cpp platform/linux/minhook.cpp platform/linux/win32.cpp \
  -w -x c++ $MH/src/trampoline.c $MH/src/hde/hde64.c -x none -pthread -ldl -o "$dir/test"
export LD_LIBRARY_PATH="$dir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
rc=0
env -u DISPLAY WAYLAND_DISPLAY=wayland-0 "$dir/test" wayland || rc=1
env -u WAYLAND_DISPLAY -u WAYLAND_SOCKET DISPLAY=:0 "$dir/test" x11 || rc=1
exit $rc
