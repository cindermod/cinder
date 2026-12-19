#!/bin/sh
# Linux counterpart of build.cmd: builds out/libcinder.so from core/, ui/, every plugins/<name>/
# folder (tests excluded) and platform/linux/. Needs g++ (C++20), gcc, node + npm, python3.
#   ./build.sh            build
#   ./build.sh clean      remove out/ first
# CINDER_SKIP_JS=1 uses the JS bundle already in out/gen (no node needed): the release build
# (tools/build_linux_release.sh) bundles JS on the host and compiles in an old-glibc container.
set -eu
cd "$(dirname "$0")"
[ "${1:-}" = clean ] && rm -rf out
MH=third_party/minhook
QJ=third_party/quickjs
CXX=${CXX:-g++}
CC=${CC:-gcc}
JOBS=${JOBS:-$(nproc)}
# Win32 sources the Linux build replaces (platform/linux/*.cpp has their counterparts).
SKIP="core/platform_win.cpp ui/settings_ui.cpp core/notify.cpp core/links.cpp core/fetch.cpp core/crashlog.cpp core/prehook.cpp core/probe.cpp plugins/betterUploadButton/native.cpp"
CXXFLAGS="-O2 -g -fPIC -std=c++20 -fvisibility=hidden -pthread -I. -Iplatform/linux/include -I$MH/include -Ithird_party/json -I$QJ \
  -Wall -Wextra -Wno-attributes -Wno-unknown-pragmas -Wno-multichar -Wno-invalid-offsetof -Wno-shadow"

[ -f "$QJ/quickjs.c" ] || { echo "run: git submodule update --init" >&2; exit 1; }
rm -rf out/obj; mkdir -p out/obj out/qjs

# QuickJS (C) is compiled once into out/qjs; delete that folder after updating the submodule.
if [ ! -f out/qjs/quickjs.o ]; then
  for f in quickjs libregexp libunicode dtoa; do
    $CC -O2 -fPIC -std=gnu11 -w -D_GNU_SOURCE -c "$QJ/$f.c" -o "out/qjs/$f.o" &
  done
  wait
fi

if [ "${CINDER_SKIP_JS:-}" = 1 ]; then
  [ -f out/gen/js_bundle.cpp ] || { echo "CINDER_SKIP_JS=1 but out/gen/js_bundle.cpp is missing" >&2; exit 1; }
else
  [ -d tools/node_modules/esbuild ] || (cd tools && npm install --silent)
  node tools/build_plugins.mjs
  python3 tools/embed_js.py
fi

# One object per source, in parallel; out/obj mirrors the tree.
srcs=$(ls core/*.cpp ui/*.cpp plugins/*/*.cpp platform/linux/*.cpp out/gen/js_bundle.cpp)
list=""
for s in $srcs; do
  case " $SKIP " in *" $s "*) continue ;; esac
  list="$list $s"
done
rm -f out/obj/fail
printf '%s\n' $list | xargs -P "$JOBS" -I{} sh -c '
  o=out/obj/$(echo "{}" | tr / _).o
  if ! '"$CXX"' '"$CXXFLAGS"' -c "{}" -o "$o" 2>"$o.log"; then echo "{}" >>out/obj/fail; fi
  grep -h "warning:" "$o.log" | head -3 || true'
if [ -f out/obj/fail ]; then
  for s in $(cat out/obj/fail); do echo "== $s"; cat "out/obj/$(echo "$s" | tr / _).o.log" | grep -E "error|note: " | head -20; done
  exit 1
fi
# MinHook's trampoline builder and instruction decoder, compiled as C++ with the Win32 stand-in.
$CXX $CXXFLAGS -w -x c++ -c $MH/src/trampoline.c -o out/obj/mh_trampoline.o
$CXX $CXXFLAGS -w -x c++ -c $MH/src/hde/hde64.c -o out/obj/mh_hde64.o

$CXX -shared -o out/libcinder.so out/obj/*.o out/qjs/*.o -pthread -ldl -lm -Wl,--no-undefined -Wl,-z,now
echo "built out/libcinder.so"
