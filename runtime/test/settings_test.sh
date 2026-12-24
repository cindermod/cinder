#!/bin/sh
# core/settings.cpp's test (test/settings_test.cpp), without Phoenix, on Linux. Run from runtime/:
#   sh test/settings_test.sh [dir]   (dir: a new or empty folder; the test works in one of its own inside it,
#                                     by default in the temporary folder)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-settings-test.XXXXXX")
chmod 711 "$dir"   # run by root, a part goes on as nobody and has to get at its own folder in here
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
"$out" "$dir/gone" snapshot
"$out" "$dir/gone" gone
"$out" "$dir/gone" "gone again"
"$out" "$dir/room" "no room"
"$out" "$dir/room" "no room again"
"$out" "$dir/held" held
"$out" "$dir/held-flush" "held flush"
"$out" "$dir/held-import" "held import"
for mode in mixed missing linked hardlink collision stays unsafe guard short odd; do
    "$out" "$dir/$mode" "$mode"
done
"$out" "$dir/named" named
"$out" "$dir/named" "named again"
"$out" "$dir/recovery" truncated
"$out" "$dir/recovery" again
# "Delete all data" goes by exact names: linux.py has to know every name that was really written here.
python3 - "$dir/recovery" "$dir/persistent" <<'EOF'
import fnmatch, os, sys
sys.path.insert(0, "../patcher")
import linux
for root in sys.argv[1:]:
    here, left = os.listdir(root), []
    assert any(n.startswith("settings.json.damaged-") for n in here), here
    linux.remove_ours(root, {n for n in here if any(fnmatch.fnmatchcase(n, p) for p in linux.DATA_NAMES)}, left)
    assert not left and not os.listdir(root), f"an uninstall leaves {os.listdir(root)}"
print("uninstall: knows every name that was written")
EOF
"$out" "$dir/blocked" blocked
"$out" "$dir/backups" backups
"$out" "$dir/backups" restart
# what isn't a step, and a folder this test didn't make, are refused before anything is written
mkdir "$dir/theirs"
for step in "$dir/new:typo" "$dir/theirs:snapshot" ":snapshot"; do
    if "$out" "${step%:*}" "${step##*:}" 2>/dev/null; then echo "FAIL: $step was not refused"; exit 1; fi
done
if [ -e "$dir/new" ] || [ -n "$(ls -A "$dir/theirs")" ]; then echo "FAIL: something was written before the refusal"; exit 1; fi
"$out" "${1:-$dir/basic}"
