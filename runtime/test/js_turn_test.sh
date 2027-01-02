#!/bin/sh
# A command's run and JavaScript that is cut off or comes inside other JavaScript, through the whole runtime
# (test/js_turn_test.cpp; core/js.cpp js_turn), linked with the objects that the runtime build made. Run the build first, then
# from runtime/: sh test/js_turn_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ -f out/obj/link ] || { echo "run the runtime build first (out/obj/link is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-js-turn-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# the build's own link command, for a program instead of libcinder.so
link=$(sed 's# -shared -o out/libcinder\.so # #' out/obj/link)
${CXX:-g++} -std=c++20 -O1 -g -Wall -pthread -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json -c test/js_turn_test.cpp -o "$dir/test.o"
sh -c "$link \"\$1\" -o \"\$2\"" link "$dir/test.o" "$dir/js_turn_test"
export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
unset CINDER_TARGET
mkdir "$dir/data" "$dir/dev"
# (CINDER_JS_DIR: the user's files run without being asked about)
CINDER_JS_DIR="$dir/dev" CINDER_DATA_DIR="$dir/data" "$dir/js_turn_test" "$dir/data"
