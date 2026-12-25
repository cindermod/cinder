#!/bin/sh
# Builds and runs owned_body_test.cpp (Linux). Run from runtime/: sh test/owned_body_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/owned_body_test.cpp -lpthread -o out/owned_body_test
exec out/owned_body_test
