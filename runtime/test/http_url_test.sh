#!/bin/sh
# core/http_url.h's URL checks (test/http_url_test.cpp). Run from runtime/: sh test/http_url_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-http-url-test.$$
${CXX:-c++} -std=c++20 -O1 -g -Wall -I. test/http_url_test.cpp -o "$out"
if "$out"; then rc=0; else rc=$?; fi
rm -f "$out"
exit $rc
