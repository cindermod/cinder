#!/bin/sh
# What users get of a built libcinder.so: a copy without its debug information, over ten times smaller, and
# that information beside it as OUT.debug. The copy names that file (.gnu_debuglink) and both keep the
# build id, so gdb and addr2line find the functions of a crash with it.
#   sh runtime/tools/strip_lib.sh LIB OUT
# OBJCOPY and STRIP name other binutils.
set -eu
[ $# = 2 ] && [ -f "$1" ] || { echo "usage: strip_lib.sh LIB OUT" >&2; exit 2; }
in=$1 out=$2
mkdir -p "$(dirname "$out")"
"${OBJCOPY:-objcopy}" --only-keep-debug "$in" "$out.debug"
chmod 644 "$out.debug"
"${STRIP:-strip}" --strip-unneeded -o "$out.tmp" "$in"
"${OBJCOPY:-objcopy}" --remove-section=.gnu_debuglink --add-gnu-debuglink="$out.debug" "$out.tmp"
mv "$out.tmp" "$out"
