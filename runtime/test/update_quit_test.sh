#!/bin/sh
# The Updater's restart keeps what plugins changed in the same turn, and a plugin can't hold it up (core/js.cpp
# cinder_js_last_jobs), through the whole runtime, linked with the objects that the runtime build made. Run the
# build first, then from runtime/: sh test/update_quit_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ -f out/obj/link ] || { echo "run the runtime build first (out/obj/link is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-update-quit-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# the build's own link command, for a program instead of libcinder.so
link=$(sed 's# -shared -o out/libcinder\.so # #' out/obj/link)
${CXX:-g++} -std=c++20 -O1 -g -Wall -pthread -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json -c test/update_quit_test.cpp -o "$dir/test.o"
sh -c "$link \"\$1\" -o \"\$2\"" link "$dir/test.o" "$dir/update_quit_test"
export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
unset CINDER_TARGET
umask 077   # (Cinder refuses a data folder that others can write to)

# round NAME JS: a made-up install with an update that is ready, and a plugin that runs JS and asks for the restart
round() {
    data="$dir/$1"
    mkdir -p "$data/userplugins" "$data/app/patcher" "$dir/dev"
    : >"$data/install.sh"
    : >"$data/app/patcher/linux_update.py"
    printf '#!/bin/sh\nexit 0\n' >"$data/python"
    printf '#!/bin/sh\necho started >>"%s/started"\n' "$data" >"$data/launcher"
    chmod +x "$data/python" "$data/launcher"
    echo "{\"python\": \"$data/python\", \"cli\": \"$data/app/patcher/linux.py\"}" >"$data/linux.json"
    echo '{"state": "staged", "latest": "9.9.9", "latest_build": "9.9.9+abc"}' >"$data/update.json"
    echo '{"plugins": {"Quits": {"enabled": true}}}' >"$data/settings.json"
    cat >"$data/userplugins/Quits.js" <<JS
import definePlugin from "@utils/types";
import * as DataStore from "@api/DataStore";
const quit = () => globalThis.__native.updateQuit("9.9.9", "9.9.9+abc");
export default definePlugin({ name: "Quits", description: "d", authors: [], enabledByDefault: true, start() { $2 } });
JS
    # (CINDER_JS_DIR: the user's files run without being asked about)
    rc=0
    CINDER_LAUNCHER="$data/launcher" CINDER_JS_DIR="$dir/dev" CINDER_DATA_DIR="$data" timeout -s KILL 30 "$dir/update_quit_test" "$data" || rc=$?
    [ $rc = 0 ] || { echo "FAIL  $1: it ended with $rc"; exit 1; }
    grep -q '"color":"new"' "$data/datastore.json" 2>/dev/null || { echo "FAIL  $1: the plugin's last change is lost"; exit 1; }
    n=0
    while [ ! -s "$data/started" ] && [ $n -lt 100 ]; do n=$((n + 1)); sleep 0.1; done
    sleep 1
    [ "$(cat "$data/started" 2>/dev/null)" = started ] || { echo "FAIL  $1: Discord isn't started again once"; exit 1; }
    echo "ok    $1"
}
round change 'DataStore.set("color", "new"); quit();'
round hang 'Promise.resolve().then(() => { for (;;); }); DataStore.set("color", "new"); quit();'
round endless 'const again = () => { Promise.resolve().then(again); }; again(); DataStore.set("color", "new"); quit();'   # (no promise waits for the next one, or the memory runs out first)
round twice 'DataStore.set("color", "new"); Promise.resolve().then(quit); quit();'
