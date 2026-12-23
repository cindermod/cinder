#!/bin/sh
# The bytecode of the embedded JavaScript (tools/js_bytecode.cpp, core/js.cpp read_bytecode), linked with the
# objects of the last Linux build (run runtime/build.sh first): it is what is loaded, it gives the same plugins as
# the source, and the source is loaded instead where it can't be read or was made by another engine.
# Run from runtime/: sh test/js_bytecode_test.sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "skipped: only the Linux build has bytecode"; exit 0; }
. test/built.inc
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
[ -n "$SAN_FLAGS" ] && export ASAN_OPTIONS="detect_leaks=0${ASAN_OPTIONS:+:$ASAN_OPTIONS}"
grep -q "tools/js_bytecode.cpp" out/gen/js_bytecode.cpp || { echo "FAIL: this build has no bytecode"; exit 1; }
tmp=$(mktemp -d "${TMPDIR:-/tmp}/cinder-js-bytecode.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
cxx="${CXX:-g++} -std=c++20 -O1 -w -pthread $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json"
$cxx -c test/js_bytecode_test.cpp -o "$tmp/main.o"
rest=$(printf '%s\n' "$BUILT_OBJS" | grep -v 'out_gen_js_')

# run NAME BUNDLE BYTECODE: the plugins with these two objects, in $tmp/NAME
run() {
  # shellcheck disable=SC2086
  $cxx "$tmp/main.o" $rest "$2" "$3" -ldl -lm -o "$tmp/$1.exe"
  "$tmp/$1.exe" "$tmp/$1.data" >"$tmp/$1"
}
failed=0
check() { if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failed=1; fi; }
bundle=out/obj/out_gen_js_bundle.cpp.o code=out/obj/out_gen_js_bytecode.cpp.o

# Unreadable, and good but made by another engine.
sed -e 's/{"\(js\|plugins\)\/\([^"]*\)", b[0-9]*, sizeof b[0-9]*}/{"\1\/\2", bad, sizeof bad}/' -e '/^static const unsigned char b/d' \
    -e 's/^const JsBytecode cinder/static const unsigned char bad[] = {1, 2, 3};\n&/' out/gen/js_bytecode.cpp >"$tmp/bad.cpp"
sed 's/^\(const char cinder_js_bytecode_key\[\] = "\)/\1other/' out/gen/js_bytecode.cpp >"$tmp/other.cpp"
$cxx -c "$tmp/bad.cpp" -o "$tmp/bad.o"
$cxx -c "$tmp/other.cpp" -o "$tmp/other.o"
# The bytecode, with nothing to fall back to.
{ echo '#include "core/js_bundle.h"'; echo 'const EmbeddedJs cinder_js_files[] = {'
  sed -n 's/^    {\("[^"]*"\), f[0-9]*.*/    {\1, "throw 1", 7},/p; s/^    {\("[^"]*"\), (const char\*).*/    {\1, "throw 1", 7},/p' out/gen/js_bundle.cpp
  echo '    {nullptr, nullptr, 0}};'; grep '^const char cinder_js_bundle_id' out/gen/js_bundle.cpp; } >"$tmp/empty.cpp"
$cxx -c "$tmp/empty.cpp" -o "$tmp/empty.o"

# A build with one plugin more, that says what String() gives of its empty start(): js/cinder.js reads it.
cat >"$tmp/empty_start.js" <<'EOF'
import definePlugin from "@utils/types";
const p = { name: "EmptyStart", description: "", authors: [], start() {
} };
p.description = "start is " + /\)\s*\{\s*\}$/.test(String(p.start));
export default definePlugin(p);
EOF
{ echo 'extern const char empty_start[];'
  sed "s|^const EmbeddedJs cinder_js_files\[\] = {|&\n    {\"plugins/emptyStart/index.js\", empty_start, $(wc -c <"$tmp/empty_start.js")},|" out/gen/js_bundle.cpp
  echo "const char empty_start[] = {$(od -An -v -tu1 "$tmp/empty_start.js" | tr -s ' \n' ',' | sed 's/^,//; s/,$//'),0};"; } >"$tmp/more.cpp"
$cxx -O0 -c "$tmp/more.cpp" -o "$tmp/more.o"
# shellcheck disable=SC2046
$cxx -Ithird_party/quickjs tools/js_bytecode.cpp "$tmp/more.o" $(printf '%s\n' "$BUILT_OBJS" | grep '^out/qjs/') -ldl -lm -o "$tmp/tool"
"$tmp/tool" "$tmp/more_code.cpp" >/dev/null
$cxx -c "$tmp/more_code.cpp" -o "$tmp/more_code.o"

run more "$tmp/more.o" "$tmp/more_code.o"
run bytecode "$tmp/empty.o" "$code"
run other "$bundle" "$tmp/other.o"
none=0
run none "$tmp/empty.o" "$tmp/other.o" || none=$?
run bad "$bundle" "$tmp/bad.o"
what="the bytecode alone loads every plugin ($(wc -l <"$tmp/bytecode"))"; check [ "$(wc -l <"$tmp/bytecode")" -ge "$(ls -d out/gen/plugins/*/ | wc -l)" ]
what="made by another engine: the source"; check cmp "$tmp/bytecode" "$tmp/other"
what="made by another engine: never read"; check [ "$none" = 1 ]
what="unreadable: the source"; check cmp "$tmp/bytecode" "$tmp/bad"
what="an empty start() is seen as one"; check grep -q '^EmptyStart | start is true' "$tmp/more"
what="the place of an error is there"; check grep -q '^Where | thrown at .*js/cinder\.js:[0-9]*:[0-9]*' "$tmp/bytecode"
exit $failed
