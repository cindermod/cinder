#!/bin/sh
# Builds test/linux_notify_test.cpp with platform/linux/notify.cpp and dbus.cpp and runs it on a session bus
# of its own (Linux only; needs dbus-daemon).
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-g++} -O1 -g -std=c++20 -Wall -Wno-unused-result $SAN_FLAGS -I. -Itest -Iplatform/linux/include test/linux_notify_test.cpp \
    platform/linux/notify.cpp platform/linux/dbus.cpp -pthread -o out/linux_notify_test
command -v dbus-daemon >/dev/null || { echo "SKIP linux_notify_test: no dbus-daemon"; exit 0; }
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
out/linux_notify_test "$dir"
