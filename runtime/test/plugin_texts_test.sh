#!/bin/sh
# The texts of plugins' elements (ui/native_page.cpp, test/plugin_texts_test.cpp), against a pretend
# Phoenix, on a build with SmolStr::new and one without. Run from runtime/: sh test/plugin_texts_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
[ "$(uname)" = Linux ] || { echo "SKIP: needs the Linux windows.h stand-in"; exit 0; }
out=${TMPDIR:-/tmp}/cinder-plugin-texts-test.$$
. test/sanitize.inc
# The settings pages are in the same file: the linker leaves them out, and with them what only they need. Not in a
# build with sanitizers, which holds on to everything: there that stays unresolved.
[ -z "$SAN_FLAGS" ] || rest="-no-pie -Wl,--unresolved-symbols=ignore-all"
${CXX:-c++} -std=c++20 -O1 -g $SAN_FLAGS -ffunction-sections -fdata-sections -I. -Iplatform/linux/include \
  -Ithird_party/minhook/include -Ithird_party/json test/plugin_texts_test.cpp ui/native_page.cpp core/smolstr.cpp \
  platform/linux/win32.cpp \
  -Wl,--gc-sections ${rest:-} -pthread -o "$out"
rc=0
"$out" || rc=1
"$out" old || rc=1
rm -f "$out"
exit $rc
