#!/bin/sh
# Cinder's start on Linux, with the built out/libcinder.so in a stand-in for Discord (test/linux_early_hooks_test.cpp): what the
# gateway receives is hooked before the plugins are compiled, and a READY that comes then waits for them.
# Run the build first. Run from runtime/: sh test/linux_early_hooks_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
[ -f out/libcinder.so ] || { echo "run the runtime build first (out/libcinder.so is missing)" >&2; exit 2; }
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-start-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -fPIE -pie test/linux_early_hooks_test.cpp -o "$dir/discord"
ln -s "$PWD/out/libcinder.so" "$dir/libcinder.so"
"$dir/discord" --map > "$dir/vp-symbols.json"
mkdir -m 700 "$dir/data"   # (Cinder takes no folder that others can read)
mkdir "$dir/home" "$dir/lib"
# Nothing here reaches the network or starts a program: no libcurl to load, no PATH.
echo none > "$dir/lib/libcurl.so.4"; echo none > "$dir/lib/libcurl.so"
# As on Wayland, where Cinder hooks this library before anything else (platform/linux/keys.cpp).
${CC:-cc} -shared -fPIC -x c -o "$dir/lib/libwayland-client.so.0" - <<'C'
static volatile int calls;
int wl_proxy_add_dispatcher(void *p, void *f, const void *i, void *d) { calls += p != d; calls += f != i; return calls; }
void wl_proxy_destroy(void *p) { calls += p != 0; calls *= 3; }
const char *wl_proxy_get_class(void *p) { return p ? "wl_keyboard" : ""; }
C
env -i PATH=/nonexistent HOME="$dir/home" LANG=C.UTF-8 WAYLAND_DISPLAY=none LD_LIBRARY_PATH="$dir/lib" ASAN_OPTIONS=detect_leaks=0 \
    CINDER_DATA_DIR="$dir/data" CINDER_TARGET="$(readlink -f "$dir/discord")" LD_PRELOAD="$SAN_PRELOAD$dir/libcinder.so" "$dir/discord"
log=$dir/data/cindercore.log
line() { grep -n -m1 -e "$1" "$log" | cut -d: -f1; }
bad=0
check() { if [ "$2" = 1 ]; then echo "ok   $1"; else echo "FAIL $1"; bad=1; fi; }
hooks=$(line 'hooks: gateway hooks in') js=$(line 'js: runtime set up and plugins loaded')
grep -E 'gateway hooks in|runtime set up|waited .* for the plugins|plugins started in' "$log" || true
check "the plugins were loaded" "$([ -n "$js" ] && echo 1)"
check "the gateway hooks went in before the plugins were compiled" "$([ -n "$hooks" ] && [ -n "$js" ] && [ "$hooks" -lt "$js" ] && echo 1)"
check "once" "$([ "$(grep -c 'hooks: gateway hooks in' "$log")" = 1 ] && echo 1)"
check "READY was seen" "$([ -n "$(line 'gateway: READY #1 ')" ] && echo 1)"
check "READY waited for the plugins" "$([ -n "$(line 'js: READY waited .* ms for the plugins to start')" ] && echo 1)"
check "the stores have it" "$([ -n "$(line 'stores: READY: 1 users')" ] && echo 1)"
[ $bad = 0 ] || { echo "--- cindercore.log"; cat "$log"; }
exit $bad
