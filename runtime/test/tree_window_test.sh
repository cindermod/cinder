#!/bin/sh
# How high a plugin's window may be and its background (ui/tree_window.h, test/tree_window_test.cpp). Run from runtime/: sh test/tree_window_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-tree-window-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall -pthread -I. test/tree_window_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
