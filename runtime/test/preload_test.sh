#!/bin/sh
# The built out/libcinder.so preloaded into a small stand-in for Phoenix (test/preload_test.cpp), many
# starts at once so that the machine is busy: every one has to load its plugins and end with 0.
# After a build. Run from runtime/: sh test/preload_test.sh
# CINDER_PRELOAD_RUNS=n starts it n times (default 60) for each of the parts about starting and quitting.
set -e
cd "$(dirname "$0")/.."
[ -f out/libcinder.so ] || { echo "FAIL: build the runtime first (sh build.sh)"; exit 1; }
runs=${CINDER_PRELOAD_RUNS:-60}
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-preload-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# The library's own setting: only the stand-in is compiled here.
CINDER_SANITIZE=
. test/sanitize.inc
case ",$(cat out/sanitize 2>/dev/null)," in
  *,address,*) SAN_PRELOAD="$(${CXX:-g++} -print-file-name=libasan.so):"; export ASAN_OPTIONS="${ASAN_OPTIONS:-detect_leaks=0:handle_segv=0:handle_abort=0}" ;;
esac
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra -I. -Ithird_party/json test/preload_test.cpp -o "$dir/phoenix" -ldl -pthread
# A libwayland-client with only what platform/linux/keys.cpp asks for; a proxy is its class name.
mkdir "$dir/lib" "$dir/runtime"
printf '%s\n' 'const char* wl_proxy_get_class(const char* p) { return p; }' \
  'static volatile int n; int wl_proxy_add_dispatcher(void* p, void* f, const void* i, void* d) { n = p && f && !i && !d; return 0; }' \
  'static volatile int gone; void wl_proxy_destroy(void* p) { gone = p != 0; }' |
  ${CC:-cc} -x c -O1 -shared -fPIC - -o "$dir/lib/libwayland-client.so.0"
ln -s "$PWD/out/libcinder.so" "$dir/runtime/libcinder.so"
"$dir/phoenix" map >"$dir/runtime/vp-symbols.json"
unset WAYLAND_DISPLAY WAYLAND_SOCKET DISPLAY XDG_DATA_HOME CINDER_DATA_DIR CINDER_JS_DIR CINDER_DIAG

failed=0
check() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; failed=1; fi; }
# start NAME ARGS...: one start with its own home and data folder ($dir/NAME); its exit status goes to NAME/status.
cat >"$dir/start" <<EOF
#!/bin/sh
d="$dir/\$1"; shift
mkdir -p "\$d/data"; chmod 700 "\$d/data"
rc=0
timeout 100 env HOME="\$d" CINDER_DATA_DIR="\$d/data" CINDER_TARGET="$dir/phoenix" LD_LIBRARY_PATH="$dir/lib" \
  LD_PRELOAD="$SAN_PRELOAD\${CINDER_TEST_RUNTIME:-$dir/runtime}/libcinder.so" "$dir/phoenix" "\$@" >"\$d/out" 2>&1 || rc=\$?
echo \$rc >"\$d/status"
EOF
chmod +x "$dir/start"
start() { "$dir/start" "$@"; }
# How many of the data folders $dir/NAME.* ended with 0. The others are named by their status.
ended() {
  ok=$(cat "$dir/$1".*/status | grep -cx 0 || true)
  [ "$ok" = "$runs" ] || cat "$dir/$1".*/status | sort | uniq -c | sed 's/^/  exit status (139: SIGSEGV, 134: abort):/'
  [ "$ok" = "$runs" ]
}

# ---- starting: Cinder's thread runs before main(), as soon as the library is loaded
for display in "" wayland-test; do
  what="X11"; [ -z "$display" ] || what="Wayland"
  seq "$runs" | WAYLAND_DISPLAY=$display xargs -P 8 -I {} "$dir/start" "start$display.{}" "$([ -z "$display" ] && echo loaded || echo keyboard)"
  rc=0; ended "start$display" || rc=1
  check $rc "$what: $runs starts, none crashed"
  n=$(grep -lE 'js: [0-9]+ plugin\(s\) loaded, 0 failed' "$dir/start$display".*/data/cindercore.log | wc -l)
  rc=0; [ "$n" = "$runs" ] || rc=1
  check $rc "$what: the plugins loaded in all of them ($n)"
  # A login that goes out before this hook isn't filtered: it comes before the plugins load.
  n=$(awk 'FNR == 1 { early = 0 } /hook ws_buffer_frame_[ab] @ .*: MH_OK/ { early++ } /js: .*plugin\(s\) loaded/ && early == 2 { n++ } END { print n + 0 }' "$dir/start$display".*/data/cindercore.log)
  rc=0; [ "$n" = "$runs" ] || rc=1
  check $rc "$what: what Discord sends is hooked before the plugins load ($n)"
done
n=$(grep -l "keys: keys and the focus come from Phoenix's Wayland keyboard" "$dir"/startwayland-test.*/data/cindercore.log | wc -l)
rc=0; [ "$n" = "$runs" ] || rc=1
check $rc "Wayland: its keyboard is listened to ($n)"

# By chance the thread can also come late enough. What it rests on is the order of the initialisers: the last is ours.
rc=0
python3 - out/libcinder.so <<'EOF' || rc=1
import os, re, subprocess, sys
lib = sys.argv[1]
names = lib + ".debug" if os.path.exists(lib + ".debug") else lib   # (a release build's names are beside it)
read = lambda *a, of=lib: subprocess.run(["readelf", "-W", *a, of], capture_output=True, text=True, check=True).stdout
at, size = (int(x, 16) for x in re.search(r"\.init_array\s+INIT_ARRAY\s+(\w+)\s+\w+\s+(\w+)", read("-S")).groups())
last = [m[2] for m in re.finditer(r"^(\w+)\s+\w+\s+R_X86_64_RELATIVE\s+(\w+)$", read("-r"), re.M) if int(m[1], 16) == at + size - 8]
ours = re.search(r"^\s*\d+:\s+(\w+)\s.*cinder_init_last", read("-s", of=names), re.M)
sys.exit(not last or not ours or int(last[0], 16) != int(ours[1], 16))
EOF
check $rc "Cinder's start is the last initialiser of the library"

# ---- quitting: exit() at any moment, with Cinder's threads at work. A user plugin keeps saving a setting and says so.
seq "$runs" | xargs -P 8 -I {} sh -c '"$0/start" quit.{} exit $(( {} * 4 ))' "$dir"
rc=0; ended quit || rc=1
check $rc "$runs exits while Cinder starts, none crashed"
for i in $(seq "$runs"); do
  mkdir -p "$dir/busy.$i/data/userplugins"
  cat >"$dir/busy.$i/data/userplugins/busy.js" <<'EOF'
import definePlugin from "@utils/types";
let n = 0;
export default definePlugin({ name: "Busy", description: "saves", authors: [{ name: "x", id: 1n }], enabledByDefault: true,
    start() {
        setInterval(() => {
            for (let i = 0; i < 50; i++) __native.pluginSettings("Busy");
            __native.settingSet("Busy", "n", String(++n));
            console.log("saved " + n);
        }, 1);
    } });
EOF
  "$dir/phoenix" allow "$dir/busy.$i/data" busy.js
done
seq "$runs" | xargs -P 8 -I {} "$dir/start" busy.{} saved 5
rc=0; ended busy || rc=1
check $rc "$runs exits while a plugin reads and saves settings, none crashed"
python3 - "$dir" "$runs" <<'EOF' && rc=0 || rc=1
import json, sys
lost = []
for i in range(1, int(sys.argv[2]) + 1):
    d = f"{sys.argv[1]}/busy.{i}"
    try:
        said, saved = int(open(d + "/out").read()), json.load(open(d + "/data/settings.json"))["plugins"]["Busy"]["n"]
        if saved < said: lost.append((said, saved))
    except (OSError, ValueError, KeyError) as e: lost.append(repr(e))
if lost: print("  said, saved:", lost[:5], len(lost))
sys.exit(bool(lost))
EOF
check $rc "what was set just before quitting is saved"
# Such a crash is rare. What it takes is a global with a destructor registered at libc: none may be.
rc=0; ! readelf --dyn-syms -W out/libcinder.so | grep -q ' UND __cxa_atexit[@ ]' || rc=1
check $rc "no global of Cinder's is destroyed at exit"

# ---- a crash: one report in the log, and the program still ends (or its own handler runs) as without Cinder
for how in "null 139" "null-handler 139" "null-once 139" "overflow 139" "threads 139" "abort 134" "raise 139"; do
  name="crash-${how% *}"
  start "$name" crash "${how% *}"
  log="$dir/$name/data/cindercore.log"
  signal=SIGSEGV; at="at Phoenix\+0x[0-9a-f]+, address 0x8, thread [0-9]+ \(phoenix\)$"
  case $how in abort*) signal=SIGABRT at='at libc\.so\.6\+0x' ;; raise*) at='at libc\.so\.6\+0x[0-9a-f]+, thread' ;;
    overflow*) at="at Phoenix\+0x[0-9a-f]+, an address that isn't null, thread" ;; esac
  rc=0
  [ "$(cat "$dir/$name/status")" = "${how#* }" ] && [ "$(grep -c 'crash: SIG' "$log")" = 1 ] &&
    grep -qE "^[0-9:.]{12} crash: $signal \\(code -?[0-9]+\\) $at" "$log" &&
    grep -qE 'crash:   called from( [A-Za-z0-9._+-]+\+0x[0-9a-f]+)+$' "$log" || rc=1
  case $how in overflow*) ;; *) grep -q 'called from.* libc\.so\.6+' "$log" || rc=1 ;; esac   # (the top 16 KB are all one function)
  case $how in null-handler*|null-once*) [ "$(grep -c 'own handler' "$dir/$name/out")" = 1 ] || rc=1 ;; esac
  [ $rc = 0 ] || { cat "$dir/$name/status"; head -c 500 "$dir/$name/out"; grep crash: "$log" || true; }
  check $rc "a crash ($how) is in the log, and goes on to who else handles it"
done
# When several threads crash at once, none may end the process while another still writes.
seq "$runs" | xargs -P 8 -I {} "$dir/start" several.{} crash threads
# (one report can have several "called from" lines)
n=$(for log in "$dir"/several.*/data/cindercore.log; do
  [ "$(grep -c 'crash: SIG' "$log")" = 1 ] && grep -q 'crash:   called from' "$log" && echo whole; done | wc -l)
rc=0; [ "$n" = "$runs" ] || rc=1
check $rc "four threads that crash at once leave one whole report ($n of $runs)"
start ignored ignored
rc=0; [ "$(cat "$dir/ignored/status")" = 0 ] && ! grep -q crash: "$dir/ignored/data/cindercore.log" || rc=1
check $rc "a fault signal that is sent while it is ignored stays ignored"

# ---- a plugin that never stops logging
mkdir -p "$dir/chatty/data/userplugins"
cat >"$dir/chatty/data/userplugins/chatty.js" <<'EOF'
import definePlugin from "@utils/types";
export default definePlugin({ name: "Chatty", description: "talks", authors: [{ name: "x", id: 1n }], enabledByDefault: true,
    start() { for (let i = 0; i < 1000; i++) console.log("x".repeat(16000)); } });
EOF
"$dir/phoenix" allow "$dir/chatty/data" chatty.js
start chatty full
log="$dir/chatty/data/cindercore.log"
size=$(wc -c <"$log")
rc=0; [ "$size" -gt 5000000 ] && [ "$size" -lt 5500000 ] && tail -n 1 "$log" | grep -q 'logs: 5 MB since Discord started' || rc=1
check $rc "one run writes 5 MB at most ($size bytes)"
start chatty exit 10
rc=0; [ "$(wc -c <"$log.1")" = "$size" ] && [ "$(wc -c <"$log")" -lt 5500000 ] || rc=1
check $rc "and the next one begins a new log"

# Crash reports that can't be turned off: no hook at all, the keyboard's included.
mkdir "$dir/nogate"
ln -s "$PWD/out/libcinder.so" "$dir/nogate/libcinder.so"
sed 's/crash_reports_gate_branch/something_else/' "$dir/runtime/vp-symbols.json" >"$dir/nogate/vp-symbols.json"
CINDER_TEST_RUNTIME="$dir/nogate" WAYLAND_DISPLAY=wayland-test start nogate exit 1500 keyboard
rc=0
grep -q 'cinder: hooks off' "$dir/nogate/data/cindercore.log" && ! grep -qE 'hook .*MH_OK|keys: held keys' "$dir/nogate/data/cindercore.log" || rc=1
check $rc "without the crash reports gate nothing is hooked"

[ $failed = 0 ] && echo "all passed" || { echo "SOME FAILED"; exit 1; }
