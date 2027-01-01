#!/bin/sh
# Starts a finished libcinder.so in a stand-in for Phoenix (test/linux_start_test.cpp), as the launcher starts it in the
# real one: the constructor, the JS engine with every bundled plugin, and with a symbol map in which only the crash
# report gate is found, also the rest of the start and the start of every plugin. What needs Phoenix's functions (hooks,
# pages, themes) isn't tested here: each part has to see that they aren't there, and stay off. Run from runtime/, after build.sh:
#   sh test/linux_start_test.sh [out/libcinder.so]
set -e
cd "$(dirname "$0")/.."
lib=${1:-out/libcinder.so}
[ -f "$lib" ] || { echo "$lib is missing: run build.sh first" >&2; exit 1; }
lib=$(readlink -f "$lib")
# the stand-in finds the library by this name among what is loaded in it
case $lib in */libcinder.so) ;; *) echo "$lib: the file has to be called libcinder.so" >&2; exit 1 ;; esac
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-start-test.XXXXXX")
dir=$(cd "$dir" && pwd -P)   # as /proc/self/exe names it
holder=""
trap '[ -z "$holder" ] || kill "$holder" 2>/dev/null || true; rm -rf "$dir"' EXIT
# The library may be a sanitizer build (out/sanitize). The stand-in is a plain program, as Phoenix is.
san=""
case $(readelf -d "$lib" 2>/dev/null || true) in *libasan*) san="$(${CXX:-g++} -print-file-name=libasan.so):" ;; esac
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -rdynamic -pthread test/linux_start_test.cpp -o "$dir/phoenix" -ldl
echo "int cinder_start_test_other;" | ${CC:-cc} -xc -shared -fPIC - -o "$dir/other.so"
failed=0
fail() { echo "FAIL $1"; failed=1; [ -z "${at:-}" ] || : > "$at/failed"; }

# prepare NAME: the folder of one start, with the library where the launcher puts it. Nothing of this computer is in it.
# The paths have letters outside ASCII and outside Latin-1 (the compiler of a release can't turn those into wide text and
# back), and the one of Cinder's data a space. (Not the library's: LD_PRELOAD can't name it then, and the launcher makes a link.)
prepare() {
  at=$dir/$1
  data="$at/Jörg Müller/日本 cinder"
  echo "== $1"
  mkdir -p "$at/lib-ö" "$at/Jörg" "$at/run" "${data%/*}"
  ln -s "$lib" "$at/lib-ö/libcinder.so"
}
# launch on|off TEXT FILE [second]: starts the stand-in there, up to TEXT in FILE. on|off: crash reports afterwards.
# Discord's "No Access" page is open then where the map is right, unless $access says "asks" (core/app_access.h).
launch() {
  opens=asks
  [ "$1" = on ] || opens=${access:-open}
  preload="$san$at/lib-ö/libcinder.so:$dir/other.so"
  if env -i HOME="$at/Jörg" XDG_RUNTIME_DIR="$at/run" PATH="$at/none" ASAN_OPTIONS=detect_leaks=0 CINDER_DATA_DIR="$data" TEST_ACCESS="$opens" \
    CINDER_TARGET="$dir/phoenix" LD_PRELOAD="$preload" "$dir/phoenix" run "$1" "${4:+$preload}" "$3" "$2"
  then :; else fail "ended with $?"; fi
}
# start on|off TEXT [second]: the same with Cinder's log
start() {
  launch "$1" "$2" "$data/cindercore.log" "${3:-}"
  log=$data/cindercore.log
  [ -f "$log" ] || { fail "no log"; return; }
  [ "$(grep -c 'start: Cinder ' "$log")" = 1 ] || fail "not one start in the log"
}
# expect TEXT: a line of the log has it
expect() { if grep -qF -- "$1" "$log"; then echo "PASS log: $1"; else fail "log without: $1"; fi; }

# names: every bundled plugin's name, one per line, from its definePlugin({ name: "..." }).
names() {
  awk 'FNR == 1 { in_it = 0 } /definePlugin\(/ { in_it = 1 }
    in_it && match($0, /^ *name: *"[^"]+"/) { gsub(/^ *name: *"|".*$/, ""); print; in_it = 0 }' $(ls plugins/*/index.ts plugins/*/index.tsx 2>/dev/null)
}
plugins=$(names | wc -l | tr -d ' ')
[ "$plugins" = "$(ls -d plugins/*/ | wc -l | tr -d ' ')" ] || fail "$plugins names found in the folders of plugins/"

# platform/linux/exit.cpp is in it: nothing is freed under Cinder's threads when the program ends
asks=$(nm -D "$lib")
# path.wstring(), path(L"...") and the like: what the start below doesn't get to would only end somebody's Discord (core/wpath.h)
case $asks in *_ZNSt7codecvtIwc11__mbstate_t*) fail "a path is made from wide text or turned into it: test/wide_paths_test.mjs" ;; *) echo "PASS no path goes through wide text" ;; esac
case $asks in *__cxa_atexit*) fail "the library's globals are destroyed when Discord quits" ;; *vp_init*) echo "PASS the library keeps its globals when Discord quits" ;; *) fail "nm shows no functions" ;; esac

prepare no-map
start on "no symbol map beside libcinder.so" second
expect "js: runtime set up and plugins loaded"
expect "js: $plugins plugin(s) loaded, 0 failed"
expect "vpcore loaded: pid="

# core/user_plugins.h collect(): what a file is allowed with (lengths in bytes, which ${#1} isn't in every shell)
allowed() {
  printf '"%s": {"sha256": "%s", "allowed": true, "fresh": true}' "$1" "$( (printf '%s:%s%s:' "$(printf %s "$1" | wc -c | tr -d ' ')" "$1" \
    "$(wc -c < "$data/userplugins/$1" | tr -d ' ')"; cat "$data/userplugins/$1") | sha256sum | cut -d' ' -f1)"
}
# all_on NAME [LINE]: every plugin on, one of the user's own that is allowed (with LINE in it), and one that isn't JavaScript.
all_on() {
  prepare "$1"
  "$dir/phoenix" map > "$at/lib-ö/vp-symbols.json"
  mkdir -m 700 "$data" "$data/userplugins"
  names | awk 'BEGIN { printf "{\"plugins\": {" } { printf "%s\"%s\": {\"enabled\": true}", (NR > 1 ? ", " : ""), $0 } END { print "}}" }' > "$data/settings.json"
  printf '%s\n' 'import definePlugin from "@utils/types";' "${2:-}" \
    'export default definePlugin({ name: "UserPluginOfTheTest", description: "", authors: [], start() {} });' > "$data/userplugins/日本 ö.js"
  echo '{ "plugins": 7,' > "$data/userplugins/broken.js"
  echo 'export default 1;' > "$data/userplugins/$(printf '\377').js"   # (a name that isn't text: asked about, as every new one)
  echo "{\"format\": 1, \"plugins\": {$(allowed "日本 ö.js"), $(allowed broken.js)}}" > "$data/user-plugins.json"
  start off "js: plugins started in "
  expect "js: $((plugins + 1)) plugin(s) loaded, 1 failed"
}

# The file takes away what the core's installs came to: without it every one of the plugins starts.
all_on every-plugin 'const n = globalThis.__native, was = n.hostInfo; n.hostInfo = () => { const i = JSON.parse(was()); delete i.states; return JSON.stringify(i); };'
expect "cinder: crash reports off (gate patched)"
missing=""
for name in $(names) UserPluginOfTheTest; do
  grep -qF "plugin $name started" "$log" || missing="$missing $name"
done
[ -z "$missing" ] && echo "PASS log: every plugin started" || fail "log without the start of:$missing"

# As it is: one that can do nothing without what this stand-in lacks stays off, and Cinder counts it (core/js.cpp plugins_lack).
all_on without-hooks
on=$(grep -c "js info: plugin .* started" "$log" || true)
off=$(sed -n 's/.*features: \([0-9]*\) plugin(s) can do nothing here.*/\1/p' "$log")
if [ "${off:-0}" -gt 0 ] && [ $((on + off)) = $((plugins + 1)) ]; then echo "PASS log: $on plugins started, $off can do nothing here"
else fail "log: $on plugins started and ${off:-no word of any} can do nothing here, of $((plugins + 1))"; fi

# Discord's "No Access" page: open without a word about it (above, and here with a launcher.json about something else), left
# alone after a no, after a file that may have said no, and where the place isn't what the map says.
access_start() {   # access_start NAME open|asks LAUNCHER_JSON LOG [SED]
  prepare "$1"
  "$dir/phoenix" map | sed "${5:-}" > "$at/lib-ö/vp-symbols.json"
  mkdir -m 700 "$data"
  printf '%s\n' "$3" > "$data/launcher.json"
  access=$2
  start off "js: plugins started in "
  access=
  expect "$4"
}
access_start access-open open '{"updates": "off"}' "access: open: "
access_start access-left asks '{"updates": "off", "app_access": false}' "stays as it is, as the user chose"
access_start access-cut-short asks '{"updates": "off", "app_access": fal' "launcher.json can't be read"
access_start access-not-found asks '{}' "Cinder can't find the place on this version of Discord" 's/app_access_answer/another_symbol/'
access_start access-other-bytes asks '{}' "Cinder can't find the place on this version of Discord" 's/"head": "0f94c0/"head": "0f95c0/'

# One file of one of Cinder's plugins, with a line added: it runs with the rest of that plugin, which comes out of the library
# (core/plugin_sources.h). replaced NAME LINE
replaced() {
  prepare "$1"
  "$dir/phoenix" map > "$at/lib-ö/vp-symbols.json"
  mkdir -m 700 "$data" "$data/userplugins" "$data/userplugins/unitConverter"
  { cat plugins/unitConverter/converter.ts; echo "$2"; } > "$data/userplugins/unitConverter/converter.ts"
  sha=$(allowed unitConverter/converter.ts | sed 's/.*"sha256": "\([^"]*\)".*/\1/')   # (only the user's file is in it)
  echo "{\"format\": 1, \"plugins\": {\"unitConverter/index.tsx\": {\"sha256\": \"$sha\", \"allowed\": true, \"fresh\": true, \"replaces\": [\"UnitConverter\"], \"base\": {}}}}" > "$data/user-plugins.json"
  echo '{"plugins": {"UnitConverter": {"enabled": true}}}' > "$data/settings.json"
  start off "js: plugins started in "
}
replaced one-file 'console.log("the user has changed this file");'
expect "js: $((plugins + 1)) plugin(s) loaded, 0 failed"
expect "the user has changed this file"
replaced one-file-with-an-error 'import { nothing } from "./none"; nothing();'   # (an import that nothing uses is no error: it is left out)
expect "js: $plugins plugin(s) loaded, 1 failed"
if grep -qF "the user has changed this file" "$log"; then fail "a file that can't be used ran"; else echo "PASS nothing of it runs"; fi

# Opened again while the last one still ends: that one has Cinder's lock, and Phoenix's own is free (platform/linux/first.cpp)
held() {   # held COMMAND...: it holds the lock until it ends
  flock -F "$data/core.lock" "$@" &
  holder=$!
  while flock -n "$data/core.lock" true; do kill -0 "$holder" 2>/dev/null || { fail "nothing holds the lock"; return; }; sleep 0.1; done
}
prepare reopened
"$dir/phoenix" map | sed 's/"head": "[^"]*"/"head": "0000"/' > "$at/lib-ö/vp-symbols.json"   # (a line of the constructor's for the log)
mkdir -m 700 "$data"
held "$dir/phoenix" ends 5
start on "cinder: hooks off"
wait "$holder" || fail "the last one ended with $?"
holder=""
expect "start: the last Discord was still ending, waited "
expect "symbol crash_reports_gate_branch: bytes at "
expect "js: $plugins plugin(s) loaded, 0 failed"

# without MODE TEXT [COMMAND...]: a start (through COMMAND) that ends without Cinder, and says TEXT
without() {
  mode=$1 text=$2
  shift 2
  "$@" env -i HOME="$at/Jörg" XDG_RUNTIME_DIR="$at/run" PATH="$at/none" ASAN_OPTIONS=detect_leaks=0 CINDER_DATA_DIR="$data" \
    CINDER_TARGET="$dir/phoenix" LD_PRELOAD="$san$at/lib-ö/libcinder.so" "$dir/phoenix" "$mode" 2> "$at/said" || fail "ended with $?"
  kill "$holder"
  wait "$holder" 2>/dev/null || true
  holder=""
  if grep -qF "Discord runs without Cinder: $text" "$at/said" && [ ! -e "$data/cindercore.log" ]; then echo "PASS it says that Cinder isn't in it, and leaves the log"
  else fail "without Cinder: said $(cat "$at/said"), folder $(ls "$data")"; fi
}
prepare stuck
mkdir -m 700 "$data"
held sleep 60
without stuck "The last Discord hasn't ended yet."

# Another Discord with a folder of its own runs, and has Cinder
prepare beside
mkdir -m 700 "$data" "$at/other"
held flock -F "$at/other/app.lock" sleep 60
while flock -n "$at/other/app.lock" true; do kill -0 "$holder" 2>/dev/null || { fail "nothing holds the other lock"; break; }; sleep 0.1; done
without beside "another Discord has it"

# The system doesn't say who holds the lock: nobody waits. (In a pid namespace of its own; not every system allows one.)
in_one="unshare -Urpf --mount-proc"
if $in_one true 2>/dev/null; then
  prepare unknown
  mkdir -m 700 "$data"
  held sleep 60
  # shellcheck disable=SC2086
  without beside "another Discord has it" $in_one
else echo "SKIP a holder that the system doesn't show: no namespaces here"; fi

# Settings that can't be read
prepare broken-settings
"$dir/phoenix" map > "$at/lib-ö/vp-symbols.json"
mkdir -m 700 "$data"
echo '{"plugins": {"MessageLogger": {"enabled": tr' > "$data/settings.json"
start off "js: plugins started in "
expect "js: $plugins plugin(s) loaded, 0 failed"
if grep -q '"enabled": tr$' "$data"/settings.json.damaged-*; then echo "PASS the damaged settings are kept in a copy"
else fail "no copy of the damaged settings: $(ls "$data")"; fi

# A folder whose name isn't text: Discord starts, and Cinder says that it stays off
prepare not-utf8
data=$at/$(printf 'j\366rg')
mkdir -m 700 "$data"
launch on "its path has to be in UTF-8. Discord runs without Cinder." "$at/said" 2>"$at/said"
if [ -z "$(ls -A "$data")" ] && [ "$(ls "$at" | wc -l)" -eq 6 ]   # (this one, prepare's four and said)
then echo "PASS nothing is written there or elsewhere"; else fail "written: $(ls "$at" "$data")"; fi

[ "$failed" = 0 ] && { echo "ok"; exit 0; }
for f in "$dir"/*/failed; do
  [ -f "$f" ] || continue
  at=${f%/failed}
  echo "== the log of ${at##*/}"
  cat "$at"/*/*/cindercore.log 2>/dev/null || echo "(none)"
done
exit 1
