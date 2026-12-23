#!/bin/sh
# platform/linux/same_program.h's test (test/linux_same_program_test.cpp).
# Run from runtime/: sh test/linux_same_program_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-same-program-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
mkdir "$dir/moved"
ln -s moved "$dir/old"
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra $SAN_FLAGS -I. test/linux_same_program_test.cpp -o "$dir/moved/app"
cp "$dir/moved/app" "$dir/moved/copy"
"$dir/moved/app" "$dir"
