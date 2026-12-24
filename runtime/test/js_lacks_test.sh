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
mkdir "$dir/data"
env -u CINDER_TARGET -u CINDER_JS_DIR CINDER_DATA_DIR="$dir/data" ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}" "$dir/js_lacks_test" "$dir/data"
