#!/bin/sh
# Nobody who reads or sets a setting waits for the disk (test/settings_slow_test.cpp), on Linux. Run from runtime/:
#   sh test/settings_slow_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-settings-slow-test.$$
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -I. -Ithird_party/json \
    test/settings_slow_test.cpp core/settings.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
