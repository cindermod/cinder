#!/bin/sh
# Builds and runs kept_frames_test.cpp (Linux, macOS). Run from runtime/: sh test/kept_frames_test.sh
set -eu
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/kept_frames_test.cpp -lpthread -o out/kept_frames_test
exec out/kept_frames_test
