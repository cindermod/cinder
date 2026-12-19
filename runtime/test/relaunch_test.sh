#!/bin/sh
# platform/linux/relaunch.cpp's test (test/relaunch_test.cpp): Phoenix's restarts, with the interposer
# preloaded as libcinder.so is. Run from runtime/: sh test/relaunch_test.sh
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-relaunch-test.XXXXXX")
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra $SAN_FLAGS -fPIC -shared -fvisibility=hidden platform/linux/relaunch.cpp -o "$dir/relaunch.so" -ldl
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra $SAN_FLAGS test/relaunch_test.cpp -o "$dir/test"
# The launcher stand-in: records the arguments it was given.
printf '#!/bin/sh\necho "$@" >> "%s/launcher"\n' "$dir" > "$dir/launcher.sh"
chmod +x "$dir/launcher.sh"
if MARK_DIR="$dir" CINDER_LAUNCHER="$dir/launcher.sh" LD_PRELOAD="$SAN_PRELOAD$dir/relaunch.so" "$dir/test"; then rc=0; else rc=$?; fi
rm -rf "$dir"
exit $rc
