#!/bin/sh
# ui/element_tree.h's test (test/element_tree_test.cpp), without Phoenix. Run from runtime/:
#   sh test/element_tree_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-element-tree-test.$$
${CXX:-c++} -std=c++20 -O2 -Wall -Wextra -I. -Ithird_party/json test/element_tree_test.cpp -o "$out"
if "$out" "$@"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
