#!/bin/sh
# test/user_native_test.cpp: core/user_native.cpp, user plugins with C++, built with the compiler of this computer.
# Run from runtime/: sh test/user_native_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-user-native-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json \
  test/user_native_test.cpp core/user_native.cpp core/run_tool.cpp core/plugins.cpp -ldl -pthread -o "$dir/user_native_test"
mkdir "$dir/data"
"$dir/user_native_test" . "$dir/data"
