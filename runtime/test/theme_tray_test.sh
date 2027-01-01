#!/bin/sh
# A theme's tray icons on Linux (test/theme_tray_test.cpp), without Discord and on a session bus of its own (needs
# dbus-daemon). Run from runtime/:
#   sh test/theme_tray_test.sh
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-g++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -pthread -I. -Itest -Ithird_party/json -Iplatform/linux/include -Ithird_party/minhook/include \
    test/theme_tray_test.cpp platform/linux/dbus.cpp ui/theme_assets.cpp core/zip_read.cpp platform/linux/win32.cpp -ldl -o out/theme_tray_test
command -v dbus-daemon >/dev/null || { echo "SKIP theme_tray_test: no dbus-daemon"; exit 0; }
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
timeout 120 out/theme_tray_test "$dir"
