#!/bin/sh
# core/settings.cpp's test (test/settings_test.cpp), without Phoenix, on Linux. Run from runtime/:
#   sh test/settings_test.sh [dir]   (dir: a new or empty folder; the test works in one of its own inside it,
#                                     by default in the temporary folder)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-settings-test.XXXXXX")
cleanup() {
    if [ -d "$dir/blocked" ]; then chmod u+w "$dir/blocked"; fi
    rm -rf "$dir"
}
trap cleanup EXIT
out=$dir/test
# Only the platform's file functions are used: the rest of the platform file (clipboard, spawn, ...)
# is dropped by the linker, with what it calls.
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/settings_test.cpp core/settings.cpp platform/linux/platform_linux.cpp -o "$out"
for mode in snapshot broken notice restored; do
    "$out" "$dir/persistent" "$mode"
done
for mode in snapshot broken dismissed; do
    "$out" "$dir/dismissed" "$mode"
done
"$out" "$dir/unsaved" unsaved
"$out" "$dir/unsaved" unsaved
for mode in mixed missing linked hardlink collision stays unsafe guard short; do
    "$out" "$dir/$mode" "$mode"
done
"$out" "$dir/recovery" truncated
"$out" "$dir/recovery" again
"$out" "$dir/blocked" blocked
"$out" "$dir/backups" backups
"$out" "$dir/backups" restart
"$out" "${1:-$dir/basic}"
