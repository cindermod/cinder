#!/bin/sh
# Builds test/linux_links_test.cpp with platform/linux/os.cpp and runs it with a made-up home (Linux only).
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include test/linux_links_test.cpp \
    platform/linux/os.cpp -ldl -pthread -o out/linux_links_test
top=$(mktemp -d)
trap 'rm -rf "$top"' EXIT
for dir in "$top/plain" "$top/with a space"; do
    mkdir -p "$dir/applications" "$dir/bin"
    printf '#!/bin/sh\n' >"$dir/bin/cinder"
    cp "$dir/bin/cinder" "$dir/bin/update-desktop-database"
    chmod +x "$dir/bin/cinder" "$dir/bin/update-desktop-database"
    for how in on off none; do PATH="$dir/bin:$PATH" XDG_DATA_HOME="$dir" out/linux_links_test "$dir" $how; done
done
