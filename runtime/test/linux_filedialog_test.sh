#!/bin/sh
# Builds test/linux_filedialog_test.cpp with platform/linux/filedialog.cpp, portal.cpp, dbus.cpp and os.cpp and runs it
# without and with a session bus of its own (Linux only; the second needs dbus-daemon).
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-g++} -O1 -g -std=c++20 -w $SAN_FLAGS -I. -Itest -Ithird_party/json -Iplatform/linux/include test/linux_filedialog_test.cpp \
    platform/linux/filedialog.cpp platform/linux/portal.cpp platform/linux/dbus.cpp platform/linux/os.cpp -ldl -pthread -o out/linux_filedialog_test
DIALOG_DIR=$(mktemp -d)
export DIALOG_DIR
trap 'rm -rf "$DIALOG_DIR"' EXIT
mkdir "$DIALOG_DIR/bin" "$DIALOG_DIR/tools"
ln -s "$(command -v sh)" "$DIALOG_DIR/tools/sh"   # (and dbus-daemon: a real zenity stays out)
daemon=$(command -v dbus-daemon || true)
PATH="$DIALOG_DIR/bin:$DIALOG_DIR/tools" "$PWD/out/linux_filedialog_test" "$DIALOG_DIR" "no bus"
rm -f "$DIALOG_DIR"/bin/*
[ -n "$daemon" ] || { echo "SKIP the portal's part: no dbus-daemon"; exit 0; }
ln -s "$daemon" "$DIALOG_DIR/tools/dbus-daemon"
PATH="$DIALOG_DIR/bin:$DIALOG_DIR/tools" "$PWD/out/linux_filedialog_test" "$DIALOG_DIR"
