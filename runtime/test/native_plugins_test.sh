#!/bin/sh
# test/native_plugins_test.cpp: core/native_plugins.cpp, once for each start of Discord it is about.
# Run from runtime/: sh test/native_plugins_test.sh.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-native-plugins-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json \
  test/native_plugins_test.cpp core/native_plugins.cpp core/user_native.cpp core/run_tool.cpp core/plugins.cpp core/zip_read.cpp -ldl -pthread -o "$dir/native_plugins_test"
mkdir "$dir/data"
# run ends as usual, crash doesn't: the start after it leaves the plugin out (cut).
checked=0
for start in 1 off unused safe run link crash cut; do
  log="$dir/$start.log"
  "$dir/native_plugins_test" "$dir/data" "$start" > "$log" || { cat "$log"; echo "in the start $start"; exit 1; }
  cat "$log"
  if [ "$start" != crash ]; then
    grep -Fxq 'ok   a look at the files while Discord closes' "$log" || { echo "Missing exit check in the start $start"; exit 1; }
    checked=$((checked+1))
  fi
done
[ "$checked" = 7 ] || exit 1
echo "$checked/7 checks passed, exit marker on every normal start"
