#!/bin/sh
# platform/linux/autostart.cpp's test (test/autostart_test.cpp), in a made-up home (Linux only).
set -e
cd "$(dirname "$0")/.."
dir=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/cinder-autostart-test.XXXXXX")" && pwd -P)
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
phoenix="$dir/config/discord/phoenix-2.0.1/bin/discord-phoenix"
mkdir -p "$dir/config/discord/install-state" "$(dirname "$phoenix")" "$dir/usr/bin" "$dir/usr/share/discord"
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra $SAN_FLAGS -I. test/autostart_test.cpp platform/linux/autostart.cpp platform/linux/relaunch.cpp -ldl -pthread -o "$phoenix"
touch "$dir/usr/share/discord/launcher.conf"
printf '#!/bin/sh\necho discord "$@"\n' > "$dir/usr/share/discord/discord"
ln -s ../share/discord/discord "$dir/usr/bin/discord"
printf '#!/bin/sh\necho cinder "$@"\n' > "$dir/cinder"
chmod +x "$dir/cinder" "$dir/usr/share/discord/discord"
HOME="$dir" MARK_DIR="$dir" XDG_CONFIG_HOME="$dir/config" CINDER_LAUNCHER="$dir/cinder" "$phoenix"
