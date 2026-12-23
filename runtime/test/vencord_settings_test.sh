#!/bin/sh
# Vencord's own settings on Linux (test/vencord_settings_test.cpp), without Phoenix. Run from runtime/:
#   sh test/vencord_settings_test.sh
set -e
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only, skipped"; exit 0; }
out=${TMPDIR:-/tmp}/cinder-vencord-settings-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/vencord_settings_test.cpp core/import_vencord.cpp platform/linux/platform_linux.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
