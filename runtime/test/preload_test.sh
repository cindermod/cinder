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
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra test/preload_test.cpp -o "$dir/phoenix" -ldl
# A libwayland-client with only what platform/linux/keys.cpp asks for; a proxy is its class name.
mkdir "$dir/lib" "$dir/runtime"
printf '%s\n' 'const char* wl_proxy_get_class(const char* p) { return p; }' \
  'static volatile int n; int wl_proxy_add_dispatcher(void* p, void* f, const void* i, void* d) { n = p && f && !i && !d; return 0; }' |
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
  seq "$runs" | WAYLAND_DISPLAY=$display xargs -P 8 -I N "$dir/start" "start$display.N" "$([ -z "$display" ] && echo loaded || echo keyboard)"
  rc=0; ended "start$display" || rc=1
  check $rc "$what: $runs starts, none crashed"
  n=$(grep -lE 'js: [0-9]+ plugin\(s\) loaded, 0 failed' "$dir/start$display".*/data/vpcore.log | wc -l)
  rc=0; [ "$n" = "$runs" ] || rc=1
  check $rc "$what: the plugins loaded in all of them ($n)"
  # A login that goes out before this hook isn't filtered: it comes before the plugins load.
  n=$(awk 'FNR == 1 { early = 0 } /hook ws_buffer_frame_[ab] @ .*: MH_OK/ { early++ } /js: .*plugin\(s\) loaded/ && early == 2 { n++ } END { print n + 0 }' "$dir/start$display".*/data/vpcore.log)
  rc=0; [ "$n" = "$runs" ] || rc=1
  check $rc "$what: what Discord sends is hooked before the plugins load ($n)"
done
n=$(grep -l "keys: held keys come from Phoenix's Wayland keyboard" "$dir"/startwayland-test.*/data/vpcore.log | wc -l)
rc=0; [ "$n" = "$runs" ] || rc=1
check $rc "Wayland: its keyboard is listened to ($n)"

# By chance the thread can also come late enough. What it rests on is the order of the initialisers: the last is ours.
rc=0
python3 - out/libcinder.so <<'EOF' || rc=1
import re, subprocess, sys
read = lambda *a: subprocess.run(["readelf", "-W", *a, sys.argv[1]], capture_output=True, text=True, check=True).stdout
at, size = (int(x, 16) for x in re.search(r"\.init_array\s+INIT_ARRAY\s+(\w+)\s+\w+\s+(\w+)", read("-S")).groups())
last = [m[2] for m in re.finditer(r"^(\w+)\s+\w+\s+R_X86_64_RELATIVE\s+(\w+)$", read("-r"), re.M) if int(m[1], 16) == at + size - 8]
ours = re.search(r"^\s*\d+:\s+(\w+)\s.*cinder_init_last", read("-s"), re.M)
sys.exit(not last or not ours or int(last[0], 16) != int(ours[1], 16))
EOF
check $rc "Cinder's start is the last initialiser of the library"

# Crash reports that can't be turned off: no hook at all, the keyboard's included.
mkdir "$dir/nogate"
ln -s "$PWD/out/libcinder.so" "$dir/nogate/libcinder.so"
sed 's/crash_reports_gate_branch/something_else/' "$dir/runtime/vp-symbols.json" >"$dir/nogate/vp-symbols.json"
CINDER_TEST_RUNTIME="$dir/nogate" WAYLAND_DISPLAY=wayland-test start nogate exit 1500 keyboard
rc=0
grep -q 'cinder: hooks off' "$dir/nogate/data/vpcore.log" && ! grep -qE 'hook .*MH_OK|keys: held keys' "$dir/nogate/data/vpcore.log" || rc=1
check $rc "without the crash reports gate nothing is hooked"

[ $failed = 0 ] && echo "all passed" || { echo "SOME FAILED"; exit 1; }
