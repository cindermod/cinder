#!/bin/sh
# Builds test/linux_vcnarrator_test.cpp with VcNarrator's native.cpp and platform/linux/os.cpp, and
# runs it with fake spd-say / speech-dispatcher programs first on PATH (Linux only).
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include test/linux_vcnarrator_test.cpp \
    plugins/vcNarrator/native.cpp platform/linux/os.cpp -ldl -pthread -o out/linux_vcnarrator_test
# Two runs, each with its own fake programs and logs: the main one, and a fresh process whose first
# speechd never answers (it must not spawn another; that used to cost ~63 s).
fakes() {
    mkdir -p "$1/bin" "$1/speech-dispatcher"
    for p in spd-say speech-dispatcher; do
        printf '#!/bin/sh\necho "$*" >> "%s/%s.log"\n' "$1" "$p" > "$1/bin/$p"
        chmod +x "$1/bin/$p"
    done
    # the spawned speechd also lists the descriptors it was given
    printf 'ls /proc/$$/fd > "%s/fds.log"\n' "$1" >> "$1/bin/speech-dispatcher"
}
fake=$(mktemp -d)
fresh=$(mktemp -d)
trap 'rm -rf "$fake" "$fresh"' EXIT
fakes "$fake"
fakes "$fresh"
unset SPEECHD_ADDRESS
# SPEECHD_CMD as a path (libspeechd's variable): the spawn must use it.
FAKE_DIR="$fake" XDG_RUNTIME_DIR="$fake" SPEECHD_CMD="$fake/bin/speech-dispatcher" PATH="$fake/bin:$PATH" out/linux_vcnarrator_test
FAKE_DIR="$fresh" XDG_RUNTIME_DIR="$fresh" PATH="$fresh/bin:$PATH" out/linux_vcnarrator_test fresh-stall
