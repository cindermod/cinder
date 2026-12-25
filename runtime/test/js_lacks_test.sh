#!/bin/sh
# What a plugin can't do here, through the whole runtime (test/js_lacks_test.cpp; core/js.cpp, js/cinder.js), linked with
# the objects that the runtime build made. Run the build first, then from runtime/: sh test/js_lacks_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ -f out/obj/link ] || { echo "run the runtime build first (out/obj/link is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-js-lacks-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# the build's own link command, for a program instead of libcinder.so
link=$(sed 's# -shared -o out/libcinder\.so # #' out/obj/link)
inc="-I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json"
${CXX:-g++} -std=c++20 -O1 -g -Wall -pthread $inc -c test/js_lacks_test.cpp -o "$dir/test.o"
sh -c "$link \"\$1\" -o \"\$2\"" link "$dir/test.o" "$dir/js_lacks_test"
export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
unset CINDER_TARGET CINDER_JS_DIR
mkdir "$dir/data" "$dir/own" "$dir/odd" "$dir/none" "$dir/dev"
CINDER_DATA_DIR="$dir/data" "$dir/js_lacks_test" "$dir/data"
# (CINDER_JS_DIR: the user's files run without being asked about)
changed() { CINDER_JS_DIR="$dir/dev" CINDER_DATA_DIR="$dir/$1" "$dir/js_lacks_test" "$dir/$1" "$2" "$1"; }
list='[1, null, {}, { name: 5 }, { name: "Translate", user: "x", on: "yes", off: "x" }, { name: "Mine", user: false, off: "x" }, { name: "NoTrack", off: "x" }, { name: "Settings", off: "x" }]'
changed own "globalThis.__cinder.hostReady = () => JSON.stringify($list)"
# the answer itself changed, on its way out of Cinder's function
way='const say = JSON.stringify; JSON.stringify = (v, ...more) => Array.isArray(v) && v.some(p => p && typeof p === "object" && "part" in p) ?'
changed odd "$way say($list) : say(v, ...more)"
changed none "$way '\"x\"' : say(v, ...more)"
