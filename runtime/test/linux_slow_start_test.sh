#!/bin/sh
# A plugin's start on a computer where other programs keep the processor (core/js_budget.h), with the built out/libcinder.so in
# a stand-in for Discord (test/linux_early_hooks_test.cpp): the process is stopped for longer than a start may take, in the
# middle of one, so that time passes in which it doesn't run. The start has to come to its end all the same.
# Run the build first. Run from runtime/: sh test/linux_slow_start_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
[ -f out/libcinder.so ] || { echo "run the runtime build first (out/libcinder.so is missing)" >&2; exit 2; }
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-slow-start-test.XXXXXX")
pid=
trap '[ -z "$pid" ] || kill -9 "$pid" 2>/dev/null || true; rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -fPIE -pie test/linux_early_hooks_test.cpp -o "$dir/discord"
ln -s "$PWD/out/libcinder.so" "$dir/libcinder.so"
"$dir/discord" --map > "$dir/vp-symbols.json"
mkdir -m 700 "$dir/data"   # (Cinder takes no folder that others can read)
mkdir "$dir/home" "$dir/lib" "$dir/data/userplugins"
# Nothing here reaches the network or starts a program: no libcurl to load, no PATH.
echo none > "$dir/lib/libcurl.so.4"; echo none > "$dir/lib/libcurl.so"
echo '{"plugins": {"SlowStart": {"enabled": true}}}' > "$dir/data/settings.json"
# It goes on once it saw the clock jump, and has a little work left then.
cat > "$dir/data/userplugins/SlowStart.js" <<'JS'
import definePlugin from "@utils/types";
export default definePlugin({
    name: "SlowStart",
    description: "Starts while the computer is busy.",
    authors: [],
    start() {
        console.log("slow start: begins");
        for (let last = Date.now(), now = last; now - last < 2000; now = Date.now()) last = now;
        let sum = 0;
        for (let i = 0; i < 300000; i++) sum += i % 7;
        console.log("slow start: ends", sum > 0);
    },
});
JS
# (CINDER_JS_DIR: Cinder doesn't ask about a new user plugin first)
env -i PATH=/nonexistent HOME="$dir/home" LANG=C.UTF-8 LD_LIBRARY_PATH="$dir/lib" ASAN_OPTIONS=detect_leaks=0 CINDER_JS_DIR="$PWD" \
    CINDER_DATA_DIR="$dir/data" CINDER_TARGET="$(readlink -f "$dir/discord")" LD_PRELOAD="$SAN_PRELOAD$dir/libcinder.so" "$dir/discord" &
pid=$!
log=$dir/data/cindercore.log
said() { grep -q -e "$1" "$log" 2>/dev/null; }
within() { i=0; until said "$2"; do i=$((i + 1)); [ $i -le $(($1 * 10)) ] || return 1; sleep 0.1; done; }
bad=0
check() { if [ "$2" = 1 ]; then echo "ok   $1"; else echo "FAIL $1"; bad=1; fi; }
if within 60 'slow start: begins'; then
    kill -STOP $pid; sleep 3.5; kill -CONT $pid
    within 20 'plugins started in' || true
    check "a start isn't cut off for the time in which the process didn't run" "$(said 'slow start: ends' && echo 1)"
    check "nothing was cut off" "$(said interrupted || echo 1)"
else
    check "the plugin's start began" 0
fi
[ $bad = 0 ] || { echo "--- cindercore.log"; cat "$log"; }
exit $bad
