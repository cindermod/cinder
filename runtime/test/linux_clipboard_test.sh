#!/bin/sh
# Builds test/linux_clipboard_test.cpp with platform/linux/clipboard.cpp and os.cpp and runs it with and
# without Phoenix's two functions; the clipboard programs on PATH are fakes (Linux only).
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include test/linux_clipboard_test.cpp \
    platform/linux/clipboard.cpp platform/linux/os.cpp platform/linux/win32.cpp -ldl -pthread -o out/linux_clipboard_test
CLIP_DIR=$(mktemp -d)
export CLIP_DIR
trap 'rm -rf "$CLIP_DIR"' EXIT
mkdir "$CLIP_DIR/bin" "$CLIP_DIR/tools"
for t in sh cat sleep; do ln -s "$(command -v $t)" "$CLIP_DIR/tools/$t"; done   # (nothing else: a real wl-copy stays out)
PATH="$CLIP_DIR/bin:$CLIP_DIR/tools" "$PWD/out/linux_clipboard_test" native "$CLIP_DIR"
PATH="$CLIP_DIR/bin:$CLIP_DIR/tools" "$PWD/out/linux_clipboard_test" programs "$CLIP_DIR"
