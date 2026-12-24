#!/bin/sh
# NotificationVolume's native side with core/plugins.cpp (test/notificationvolume_native_test.cpp),
# without Phoenix: with Windows' stack arguments, then with Linux' registers. Run from runtime/: sh test/notificationvolume_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-nv-native-test.$$
. test/sanitize.inc
rc=0
for abi in -DCINDER_WIN64_SLOTS -UCINDER_WIN64_SLOTS; do
  ${CXX:-c++} -std=c++20 -O1 -g -Wall $abi $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/minhook/include -Ithird_party/json \
    test/notificationvolume_native_test.cpp plugins/notificationVolume/native.cpp core/plugins.cpp -pthread -o "$out"
  "$out" || rc=$?
done
rm -f "$out"
exit $rc
