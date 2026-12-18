#!/bin/sh
# Builds test/linux_vcnarrator_test.cpp with VcNarrator's native.cpp and platform/linux/os.cpp, and
# runs it with fake spd-say / speech-dispatcher programs first on PATH (Linux only).
set -e
cd "$(dirname "$0")/.."
mkdir -p out
${CXX:-g++} -O1 -std=c++20 -w -I. -Ithird_party/json -Iplatform/linux/include test/linux_vcnarrator_test.cpp \
    plugins/vcNarrator/native.cpp platform/linux/os.cpp -ldl -pthread -o out/linux_vcnarrator_test
fake=$(mktemp -d)
trap 'rm -rf "$fake"' EXIT
mkdir -p "$fake/bin" "$fake/speech-dispatcher"
for p in spd-say speech-dispatcher; do
    printf '#!/bin/sh\necho "$*" >> "%s/%s.log"\n' "$fake" "$p" > "$fake/bin/$p"
    chmod +x "$fake/bin/$p"
done
unset SPEECHD_ADDRESS
FAKE_DIR="$fake" XDG_RUNTIME_DIR="$fake" PATH="$fake/bin:$PATH" out/linux_vcnarrator_test
