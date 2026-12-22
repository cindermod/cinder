#!/bin/sh
# core/image_policy.h's test (test/image_policy_test.cpp): which pictures load, their slots and the limit
# on downloads, over ten simulated minutes. Run from runtime/: sh test/image_policy_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-image-policy-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra $SAN_FLAGS -I. test/image_policy_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
