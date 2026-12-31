#!/bin/sh
# ui/slider_track.h: what a click on a SLIDER's track sets (test/slider_track_test.cpp). Run from runtime/: sh test/slider_track_test.sh
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
out=${TMPDIR:-/tmp}/cinder-slider-track-test.$$
# shellcheck disable=SC2086
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Ithird_party/json test/slider_track_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
