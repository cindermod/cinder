#!/bin/sh
# plat::watch_folder (test/watch_folder_test.cpp), without Phoenix. Run from runtime/: sh test/watch_folder_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-watch-folder-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -ffunction-sections -Wl,--gc-sections $SAN_FLAGS -I. -Iplatform/linux/include \
  test/watch_folder_test.cpp platform/linux/platform_linux.cpp -pthread -o "$dir/watch_folder_test"
mkdir "$dir/data"
"$dir/watch_folder_test" "$dir/data"
