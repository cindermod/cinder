#!/bin/sh
# core/dev_log.h's test (test/dev_log_test.cpp), without Phoenix, on Linux, with the source map of a plugin as
# tools/build_plugins.mjs builds it. Run from runtime/, after a build: sh test/dev_log_test.sh
set -e
cd "$(dirname "$0")/.."
built=out/gen/plugins/jumpToTop/index.js
[ -f "$built.map" ] || { echo "run node tools/build_plugins.mjs first ($built.map is missing)" >&2; exit 2; }
# A line that is once in the source and once in the bundle, whatever else is in them.
text='name: "JumpToTop"'
at=$(grep -nF "$text" "$built" | cut -d: -f1)
file=$(ls plugins/jumpToTop/index.ts*)
line=$(grep -nF "$text" "$file" | cut -d: -f1)
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-dev-log-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. -Ithird_party/json test/dev_log_test.cpp -o "$dir/test"
"$dir/test" "$dir" "plugins/jumpToTop/index.js:$at:5" "$line" "$file"
