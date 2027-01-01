#!/bin/sh
# The discord:// entry of the desktop (test/url_handler_test.cpp), in a temporary folder and without Phoenix.
# Run from runtime/:
#   sh test/url_handler_test.sh
set -e
cd "$(dirname "$0")/.."
out=$(mktemp -d "${TMPDIR:-/tmp}/cinder-url-handler.XXXXXX")
trap 'rm -rf "$out"' EXIT
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/url_handler_test.cpp platform/linux/os.cpp platform/linux/win32.cpp -o "$out/test" -ldl
"$out/test" "$out/Jörg日本"
