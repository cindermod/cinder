#!/bin/sh
# BetterUploadButton on Linux, plugins/betterUploadButton/native.cpp (test/linux_upload_button_test.cpp),
# without Phoenix.
# Run from runtime/: sh test/linux_upload_button_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-linux-upload-button-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
  test/linux_upload_button_test.cpp plugins/betterUploadButton/native.cpp platform/linux/win32.cpp -pthread -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
