#!/bin/sh
# platform/linux/crash_trace.cpp (test/linux_crash_trace_test.cpp), Linux only. Run from runtime/: sh test/linux_crash_trace_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -sm)" = "Linux x86_64" ] || { echo "Linux on x86-64 only"; exit 0; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-crash-trace-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
cxx="${CXX:-c++} -std=c++20 -O2 -g -Wall -Wextra -Wno-attributes -pthread -I. -Iplatform/linux/include"
$cxx -c platform/linux/crash_trace.cpp -o "$dir/crash_trace.o"
# It runs in a signal handler: nothing but these from outside (man 7 signal-safety; time and localtime_r are for the setup).
# (Ubuntu's compiler takes the forms of memmove, memset, read and poll that check a size first: __memmove_chk.)
allowed=" __errno_location clock_gettime close getpid localtime_r memchr memmove memset open poll read syscall time write __stack_chk_fail _GLOBAL_OFFSET_TABLE_ cinder_unguarded_fault _Z13cinder_log_fdv "
for f in $(nm -u "$dir/crash_trace.o" | awk '{print $NF}' | sed 's/@.*//; s/^open64$/open/; s/^__\(mem.*\|read\|poll\)_chk$/\1/'); do
  case "$allowed" in *" $f "*) ;; *) echo "FAIL: crash_trace.cpp uses $f, which isn't on the list of what a signal handler may call"; exit 1 ;; esac
done
$cxx test/linux_crash_trace_test.cpp platform/linux/win32.cpp "$dir/crash_trace.o" -ldl -o "$dir/crash-test"
"$dir/crash-test"
