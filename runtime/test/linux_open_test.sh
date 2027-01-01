#!/bin/sh
# Builds test/linux_open_test.cpp with platform/linux/open.cpp, portal.cpp, dbus.cpp and os.cpp and runs it with a fake
# xdg-open (Linux only; the part with a session bus needs dbus-daemon).
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Itest -Ithird_party/json -Iplatform/linux/include test/linux_open_test.cpp \
    platform/linux/open.cpp platform/linux/portal.cpp platform/linux/dbus.cpp platform/linux/os.cpp platform/linux/win32.cpp -ldl -pthread -o out/linux_open_test
OPEN_DIR=$(mktemp -d)
export OPEN_DIR
trap 'rm -rf "$OPEN_DIR"' EXIT
mkdir "$OPEN_DIR/bin"
cat > "$OPEN_DIR/bin/xdg-open" <<'FAKE'
#!/bin/sh
echo "$# $*" > "$OPEN_DIR/args.new" && mv "$OPEN_DIR/args.new" "$OPEN_DIR/args"
[ -z "$FAKE_SLEEP" ] || sleep "$FAKE_SLEEP"
exit "${FAKE_EXIT:-0}"
FAKE
sed 's/echo "/echo "launcher /' "$OPEN_DIR/bin/xdg-open" > "$OPEN_DIR/a launcher"
chmod +x "$OPEN_DIR/bin/xdg-open" "$OPEN_DIR/a launcher"
bus=$(command -v dbus-daemon >/dev/null && echo bus) || echo "SKIP the session bus's part: no dbus-daemon"
# shellcheck disable=SC2086
PATH="$OPEN_DIR/bin:$PATH" out/linux_open_test "$OPEN_DIR" $bus
PATH="$OPEN_DIR/bin:$PATH" out/linux_open_test "$OPEN_DIR" wayland
PATH="$OPEN_DIR/bin:$PATH" out/linux_open_test "$OPEN_DIR" old
