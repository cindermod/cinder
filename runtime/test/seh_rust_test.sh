#!/bin/sh
# core/seh.h's fault guard on Linux against real Rust panics (test/seh_rust_test.cpp and .rs). Skipped without rustc.
# Run from runtime/:  sh test/seh_rust_test.sh
set -e
cd "$(dirname "$0")/.."
command -v rustc >/dev/null 2>&1 && rustc --version >/dev/null 2>&1 || { echo "SKIP seh_rust_test: no rustc"; exit 0; }
out=$(mktemp -d "${TMPDIR:-/tmp}/cinder-seh-rust.XXXXXX")
trap 'rm -rf "$out"' EXIT
rustc --edition 2021 -O -C panic=unwind --crate-type cdylib test/seh_rust_test.rs -o "$out/libpanics.so"
# std::panicking::catch_unwind::cleanup (std::panicking::try::cleanup in an older std)
at=$(nm "$out/libpanics.so" | grep -E 'panicking.*(catch_unwind|try).*cleanup' | cut -d' ' -f1 | head -n1)
[ -n "$at" ] || { echo "SKIP seh_rust_test: this Rust's cleanup has another name"; exit 0; }
${CXX:-c++} -std=c++20 -O2 -g -Wall -Wextra -Werror=clobbered -Wno-attributes -pthread -I. -Iplatform/linux/include \
    test/seh_rust_test.cpp platform/linux/win32.cpp -ldl -o "$out/test"
"$out/test" "$out/libpanics.so" "$at"
