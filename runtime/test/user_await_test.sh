#!/bin/sh
# Top-level await through the normal plugin loader, linked with the objects from runtime/build.sh.
set -e
cd "$(dirname "$0")/.."
[ -f out/obj/link ] || { echo "run the runtime build first (out/obj/link is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-user-await-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# the build's own link command, for a program instead of libcinder.so
link=$(sed 's# -shared -o out/libcinder\.so # #' out/obj/link)
${CXX:-g++} -std=c++20 -O1 -g -Wall -pthread -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json -c test/user_await_test.cpp -o "$dir/test.o"
sh -c "$link \"\$1\" -o \"\$2\"" link "$dir/test.o" "$dir/user_await_test"
unset CINDER_TARGET
"$dir/user_await_test" "$dir" > "$dir/result.log" || { cat "$dir/result.log"; exit 1; }
cat "$dir/result.log"
grep -Fxq '11/11 checks passed, user plugin await' "$dir/result.log" || { echo 'Missing final await check'; exit 1; }
