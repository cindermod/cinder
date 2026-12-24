#!/bin/sh
# logger_test.cpp on Linux (build.cmd builds it on Windows; linux_stubs.cpp has the few Win32 calls
# it makes). Run from anywhere: sh runtime/plugins/messageLogger/test/logger_test.sh
# It runs in a temp folder (settings_test.json goes there), where "..\index.tsx", the name the
# test opens, points at the plugin's index.tsx. Fails if it does not exit within 180 s.
set -e
here=$(cd "$(dirname "$0")" && pwd)
RT=$here/../../..
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-logger-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
${CXX:-c++} -std=c++20 -O1 -w -pthread -ffunction-sections -Wl,--gc-sections \
    -I"$RT" -I"$RT/third_party/json" -I"$RT/platform/linux/include" \
    "$here/logger_test.cpp" "$here/linux_stubs.cpp" "$here/../logger.cpp" "$RT/core/settings.cpp" "$RT/core/plugins.cpp" \
    "$RT/core/deferred.cpp" "$RT/platform/linux/platform_linux.cpp" -o "$dir/logger_test"
ln -s "$here/../index.tsx" "$dir/..\\index.tsx"
cd "$dir"
if timeout 180 ./logger_test; then rc=0; else rc=$?; fi
[ $rc = 124 ] && echo "FAIL: did not exit within 180 s"
exit $rc
