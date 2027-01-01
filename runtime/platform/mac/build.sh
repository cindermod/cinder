#!/bin/bash
# Builds out/mac/libcinder.dylib (arm64) from the portable core, the macOS platform layer and the
# embedded JS. Run on a Mac with Xcode's command line tools; node (for esbuild) and python3 on PATH.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=out/mac
QJ=third_party/quickjs
CXXFLAGS=(-std=c++20 -O2 -fPIC -fvisibility=hidden -arch arm64 -mmacosx-version-min=13.0 -I. -Iplatform/mac/include -Ithird_party/json -I$QJ -Wno-deprecated-declarations)
mkdir -p "$OUT/obj" "$OUT/qjs"

# QuickJS (C), reused while its stamp (tools/qjs_stamp.py: the submodule commit, its sources, the
# compiler, the flags) still matches; else built again.
QFLAGS="-std=c11 -O2 -fPIC -fvisibility=hidden -arch arm64 -mmacosx-version-min=13.0 -w"
rc=0; python3 tools/qjs_stamp.py check "$OUT/qjs" --ext .o --compiler clang --flags "$QFLAGS" || rc=$?
[ "$rc" -le 1 ] || exit 1
if [ "$rc" = 1 ]; then
    for f in quickjs libregexp libunicode dtoa; do
        clang $QFLAGS -c "$QJ/$f.c" -o "$OUT/qjs/$f.o"
    done
    python3 tools/qjs_stamp.py write "$OUT/qjs" --ext .o --compiler clang --flags "$QFLAGS"
fi
# The QuickJS commit, for core/js.cpp's log line and tools/release.py's check.
python3 tools/qjs_stamp.py header out/gen/qjs_commit.h --objects "$OUT/qjs" --ext .o

[ -d tools/node_modules/esbuild ] && [ -d tools/node_modules/sucrase ] && [ -d tools/node_modules/fflate ] || (cd tools && npm install --silent)
node tools/build_plugins.mjs
python3 tools/embed_js.py

# The parts of the runtime that are already portable; the rest joins as it gets a platform layer.
SRCS=(core/settings.cpp core/file_writer.cpp core/broken.cpp core/plugins.cpp core/import_vencord.cpp core/js.cpp core/zip_read.cpp core/native_plugins.cpp core/user_native.cpp core/run_tool.cpp core/symbols.cpp core/health.cpp core/gateway_events.cpp core/deferred.cpp
      core/context_menu.cpp core/updater_native.cpp plugins/messageLogger/logger.cpp plugins/messageLogger/native.cpp ui/native_page.cpp out/gen/js_bundle.cpp)
rm -f "$OUT"/obj/*.o
for s in "${SRCS[@]}"; do
    clang++ "${CXXFLAGS[@]}" -c "$s" -o "$OUT/obj/$(basename "${s%.*}").o"
done
for s in platform/mac/*.mm; do
    clang++ "${CXXFLAGS[@]}" -fobjc-arc -c "$s" -o "$OUT/obj/$(basename "${s%.*}").o"
done
for s in platform/mac/*.cpp; do
    [ -e "$s" ] || continue
    [ "$s" = platform/mac/init_last.cpp ] && continue
    clang++ "${CXXFLAGS[@]}" -c "$s" -o "$OUT/obj/$(basename "${s%.*}").o"
done
# Linked last on purpose: its constructor starts Cinder's thread once every initialiser has run
# (dyld runs them in link order; see init_last.cpp).
clang++ "${CXXFLAGS[@]}" -c platform/mac/init_last.cpp -o "$OUT/init_last.o"

clang++ -arch arm64 -mmacosx-version-min=13.0 -dynamiclib -o "$OUT/libcinder.dylib" \
    "$OUT"/obj/*.o "$OUT"/qjs/{quickjs,libregexp,libunicode,dtoa}.o "$OUT/init_last.o" \
    -framework Foundation -framework AppKit -framework CoreServices -framework ImageIO -framework CoreGraphics -framework QuartzCore -framework Metal -framework UserNotifications \
    -install_name @rpath/libcinder.dylib
echo "built $OUT/libcinder.dylib"
