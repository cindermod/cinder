#!/bin/sh
# Linux counterpart of build.cmd: builds out/libcinder.so from core/, ui/, every plugins/<name>/
# folder (tests excluded) and platform/linux/. Needs g++ (C++20), gcc, node + npm, python3.
#   ./build.sh            build what changed since the last build
#   ./build.sh clean      remove out/ first
# CINDER_SKIP_JS=1 uses the JS bundle already in out/gen (no node needed): the release build
# (tools/build_linux_release.sh) bundles JS on the host and compiles in an old-glibc container.
# CINDER_SANITIZE=address, undefined or address,undefined builds a libcinder.so with GCC's
# AddressSanitizer / UndefinedBehaviorSanitizer (docs/building.md): the launcher puts libasan
# first in LD_PRELOAD for it. The next build without it rebuilds everything plain again.
#
# Incremental: every object has a dependency file (-MMD -MP) and is recompiled when its source or a
# header it includes is newer than the object, or one of them is gone. A change of compiler or flags
# (out/obj/flags) recompiles everything. Only the objects of the current source list are linked, so
# the object of a deleted source is never linked.
set -eu
cd "$(dirname "$0")"

# One object: build.sh --compile c|cxx|mh SRC OBJ (xargs runs these in parallel; flags from the env).
if [ "${1:-}" = --compile ]; then
  kind=$2 src=$3 o=$4
  if [ -f "$o" ] && [ -f "$o.d" ]; then
    # The first rule of the .d file, "OBJ: SRC HEADER ..." continued with backslashes (the phony
    # "HEADER:" rules -MP adds follow it).
    deps=$(awk '{ c = sub(/\\$/, ""); printf "%s ", $0; if (!c) exit }' "$o.d" | sed 's/^[^:]*://')
    stale=""
    for f in $deps; do
      if [ ! -e "$f" ] || [ "$f" -nt "$o" ]; then stale=1; break; fi
    done
    [ -z "$stale" ] && exit 0
  fi
  case $kind in
    c) cmd="$CC $CFLAGS" ;;
    cxx) cmd="$CXX $CXXFLAGS" ;;
    mh) cmd="$CXX $CXXFLAGS -w -x c++" ;;   # MinHook's C, compiled as C++ with the Win32 stand-in
  esac
  # Written next to the object and renamed when complete: a stopped build leaves no object that
  # looks up to date.
  # shellcheck disable=SC2086
  if $cmd -MMD -MP -MF "$o.d.tmp" -MT "$o" -c "$src" -o "$o.tmp" 2>"$o.log"; then
    mv "$o.d.tmp" "$o.d"
    mv "$o.tmp" "$o"
    grep -h "warning:" "$o.log" | head -3 || true
  else
    rm -f "$o.tmp" "$o.d.tmp"
    echo "$src $o.log" >>out/obj/fail
  fi
  exit 0
fi

[ "${1:-}" = clean ] && rm -rf out
MH=third_party/minhook
QJ=third_party/quickjs
CXX=${CXX:-g++}
CC=${CC:-gcc}
JOBS=${JOBS:-$(nproc)}
# Win32 sources the Linux build replaces (platform/linux/*.cpp has their counterparts), and init_last.cpp (below).
SKIP="core/platform_win.cpp ui/settings_ui.cpp core/notify.cpp core/links.cpp core/fetch.cpp core/crashlog.cpp core/prehook.cpp core/probe.cpp plugins/betterUploadButton/native.cpp platform/linux/init_last.cpp"
# -fno-optimize-sibling-calls: hooks forward more stack arguments than some functions take (ARGS20),
# and those extra slots are the caller's own locals. A tail call writes the saved copies back there,
# which undoes a change the hook made to a local it was given (a menu's Vec, regrown: Phoenix then
# read the freed one). A plain call only reads them. test/hook_stack_args_test.sh
CXXFLAGS="-O2 -fno-optimize-sibling-calls -g -fPIC -std=c++20 -fvisibility=hidden -pthread -I. -Iplatform/linux/include -I$MH/include -Ithird_party/json -I$QJ \
  -Wall -Wextra -Wno-attributes -Wno-unknown-pragmas -Wno-multichar -Wno-invalid-offsetof -Wno-shadow"
# QuickJS: -O3, and hidden, so that its calls to itself go straight and can be inlined.
CFLAGS="-O3 -fPIC -fvisibility=hidden -std=gnu11 -w -D_GNU_SOURCE"
EXPORTS=platform/linux/exports.map
LDFLAGS="-pthread -ldl -lm -Wl,--no-undefined -Wl,-z,now -Wl,--version-script=$EXPORTS"
SANITIZE=${CINDER_SANITIZE:-}
case ",$SANITIZE," in
  ,,) ;;
  *,address,*|*,undefined,*)
    for s in $(echo "$SANITIZE" | tr , ' '); do
      case $s in address|undefined) ;; *) echo "CINDER_SANITIZE: $s is not address or undefined" >&2; exit 1 ;; esac
    done
    san="-fsanitize=$SANITIZE -fno-omit-frame-pointer"
    CXXFLAGS="$CXXFLAGS $san"
    CFLAGS="$CFLAGS $san"
    LDFLAGS="$LDFLAGS -fsanitize=$SANITIZE" ;;
  *) echo "CINDER_SANITIZE: $SANITIZE is not address, undefined or address,undefined" >&2; exit 1 ;;
esac
export CXX CC CXXFLAGS CFLAGS

[ -f "$QJ/quickjs.c" ] || { echo "run: git submodule update --init" >&2; exit 1; }

# A different compiler or different flags: nothing built before is reused.
flags=$(printf '%s\n' "$(command -v "$CXX") $($CXX --version 2>&1 | head -1)" "$CXXFLAGS" \
                      "$(command -v "$CC") $($CC --version 2>&1 | head -1)" "$CFLAGS" "$LDFLAGS")
if [ "$flags" != "$(cat out/obj/flags 2>/dev/null)" ]; then
  [ -d out/obj ] && echo "compiler or flags changed: rebuilding everything"
  rm -rf out/obj out/qjs
fi
mkdir -p out/obj out/qjs
printf '%s\n' "$flags" >out/obj/flags
printf '%s\n' "$SANITIZE" >out/sanitize   # read by test/sanitize.inc (qjs_smoke links out/qjs)

if [ "${CINDER_SKIP_JS:-}" = 1 ]; then
  [ -f out/gen/js_bundle.cpp ] || { echo "CINDER_SKIP_JS=1 but out/gen/js_bundle.cpp is missing" >&2; exit 1; }
else
  [ -d tools/node_modules/esbuild ] || (cd tools && npm install --silent)
  node tools/build_plugins.mjs      # rebundles only the plugins whose files changed
  python3 tools/embed_js.py         # rewrites out/gen/js_bundle.cpp only when its content changed
fi
# The QuickJS commit, for core/js.cpp's log line and tools/release.py's check (rewritten only when it
# changed; kept as it is where there is no git, as in the release container's copy).
python3 tools/qjs_stamp.py header out/gen/qjs_commit.h

# The jobs, before the bytecode: "kind source object". Objects keep build.cmd's flat names (out/obj/core_js.cpp.o).
jobs=""
objs=""
for s in $(ls core/*.cpp ui/*.cpp plugins/*/*.cpp platform/linux/*.cpp) out/gen/js_bundle.cpp; do
  case " $SKIP " in *" $s "*) continue ;; esac
  o=out/obj/$(echo "$s" | tr / _).o
  jobs="$jobs cxx $s $o"
  objs="$objs $o"
done
jobs="$jobs mh $MH/src/trampoline.c out/obj/mh_trampoline.o mh $MH/src/hde/hde64.c out/obj/mh_hde64.o"
objs="$objs out/obj/mh_trampoline.o out/obj/mh_hde64.o"
# Linked last: its constructor starts Cinder once every other file's globals exist.
last=out/obj/platform_linux_init_last.cpp.o
jobs="$jobs cxx platform/linux/init_last.cpp $last"
qjs=""
for f in dtoa libregexp libunicode quickjs; do
  jobs="$jobs c $QJ/$f.c out/qjs/$f.o"
  qjs="$qjs out/qjs/$f.o"
done
by=out/obj/out_gen_js_bytecode.cpp.o
objs="$objs $by"
dup=$(printf '%s\n' $objs | sort | uniq -d)
[ -z "$dup" ] || { echo "two sources map to the same object: $dup" >&2; exit 1; }

compile() {
  rm -f out/obj/fail
  printf '%s %s %s\n' "$@" | xargs -P "$JOBS" -n 3 sh "$PWD/build.sh" --compile
  [ -f out/obj/fail ] || return 0
  while read -r s log; do echo "== $s"; grep -E "error|note: " "$log" | head -20; done <out/obj/fail
  exit 1
}
# shellcheck disable=SC2086
compile $jobs

# The bundled JavaScript as bytecode, by a tool made of this build's own QuickJS and js_bundle.cpp (so it is
# made here also in the release container and with CINDER_SKIP_JS=1). Where the tool can't run (a cross
# compiler), the library has none and reads the source.
made=out/obj/js_bytecode.stamp
tool="out/obj/js_bytecode"
stale=""
for f in tools/js_bytecode.cpp core/js_bundle.h out/gen/qjs_commit.h out/obj/out_gen_js_bundle.cpp.o $qjs; do
  [ -f "$made" ] && [ -f out/gen/js_bytecode.cpp ] && [ ! "$f" -nt "$made" ] || { stale=1; break; }
done
if [ -n "$stale" ]; then
  # shellcheck disable=SC2086
  $CXX $CXXFLAGS tools/js_bytecode.cpp out/obj/out_gen_js_bundle.cpp.o $qjs -o "$tool" $LDFLAGS
  rc=0
  "$tool" out/gen/js_bytecode.cpp || rc=$?
  if [ "$rc" = 126 ] || [ "$rc" = 127 ]; then
    echo "js: the bytecode tool can't run here, so libcinder.so reads the source"
    printf '%s\n' '#include "core/js_bundle.h"' 'const JsBytecode cinder_js_bytecode[] = {{nullptr, nullptr, 0}};' \
      'const char cinder_js_bytecode_key[] = "";' >out/gen/js_bytecode.cpp
  elif [ "$rc" != 0 ]; then
    echo "tools/js_bytecode.cpp failed ($rc)" >&2
    exit 1
  fi
  : >"$made"
fi
compile cxx out/gen/js_bytecode.cpp "$by"

# Link in the order the old out/obj/*.o glob gave (static initialisers run in link order), taking
# only this build's objects.
link=""
for o in out/obj/*.o; do
  case " $objs " in *" $o "*) link="$link $o" ;; esac
done
link="$link $qjs $last"
cmd="$CXX -shared -o out/libcinder.so$link $LDFLAGS"
relink=""
[ -f out/libcinder.so ] && [ "$cmd" = "$(cat out/obj/link 2>/dev/null)" ] || relink=1
if [ -z "$relink" ]; then
  for o in $link $EXPORTS; do [ "$o" -nt out/libcinder.so ] && { relink=1; break; }; done
fi
if [ -n "$relink" ]; then
  # shellcheck disable=SC2086
  $CXX -shared -o out/libcinder.so.tmp$link $LDFLAGS
  mv out/libcinder.so.tmp out/libcinder.so
  rm -f out/libcinder.so.debug   # of an earlier release build (tools/strip_lib.sh)
  printf '%s\n' "$cmd" >out/obj/link
  echo "built out/libcinder.so${SANITIZE:+ (sanitize: $SANITIZE)}"
else
  echo "out/libcinder.so is up to date"
fi
