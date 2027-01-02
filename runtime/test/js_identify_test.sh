#!/bin/sh
# A sign-in that comes before the plugins have started has their changes all the same (test/js_identify_test.cpp;
# core/js.cpp, core/js_lock.h), through the whole runtime, linked with the objects that the runtime build made. Run the build
# first, then from runtime/: sh test/js_identify_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ -f out/obj/link ] || { echo "run the runtime build first (out/obj/link is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-js-identify-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# the build's own link command, for a program instead of libcinder.so
link=$(sed 's# -shared -o out/libcinder\.so # #' out/obj/link)
${CXX:-g++} -std=c++20 -O1 -g -Wall -pthread -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json -c test/js_identify_test.cpp -o "$dir/test.o"
sh -c "$link \"\$1\" -o \"\$2\"" link "$dir/test.o" "$dir/js_identify_test"
export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
unset CINDER_TARGET
mkdir "$dir/dev"
# On a very busy computer the JS lock isn't free in time, and the sign-in goes on without the plugins: so up to three times.
for how in early unused never failed; do
    # failed measures the process's memory, and AddressSanitizer keeps up to 256 MB of what was freed to find a later use of it
    [ "$how" != failed ] || ASAN_OPTIONS="$ASAN_OPTIONS:quarantine_size_mb=0:thread_local_quarantine_size_kb=0:allocator_release_to_os_interval_ms=0"
    for try in 1 2 3; do
        rm -rf "$dir/data"
        mkdir "$dir/data"
        # (CINDER_JS_DIR: the user's files run without being asked about)
        CINDER_JS_DIR="$dir/dev" CINDER_DATA_DIR="$dir/data" "$dir/js_identify_test" "$dir/data" "$how" && continue 2
    done
    exit 1
done
