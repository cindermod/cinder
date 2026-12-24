#!/bin/sh
# Hooks must not write to their caller's stack (test/hook_stack_args_test.cpp), with the optimizer
# flags build.sh compiles the runtime with. Run from runtime/: sh test/hook_stack_args_test.sh
set -e
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in Linux-x86_64) ;; *) echo "SKIP: x86-64 Linux only"; exit 0 ;; esac
flags=$(sed -n 's/^CXXFLAGS="\(.*\) -g .*/\1/p' build.sh)
[ -n "$flags" ] || { echo "FAIL: no optimizer flags found in build.sh"; exit 1; }
out=${TMPDIR:-/tmp}/cinder-hook-stack-args-test.$$
# shellcheck disable=SC2086
. test/sanitize.inc
${CXX:-c++} -std=c++20 $flags -g -fno-pie -no-pie -Wall $SAN_FLAGS test/hook_stack_args_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
