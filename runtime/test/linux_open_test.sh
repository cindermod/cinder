#!/bin/sh
# Builds test/linux_open_test.cpp with platform/linux/open.cpp and os.cpp and runs it with a fake xdg-open
# (Linux only).
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include test/linux_open_test.cpp \
    platform/linux/open.cpp platform/linux/os.cpp platform/linux/win32.cpp -ldl -pthread -o out/linux_open_test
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
chmod +x "$OPEN_DIR/bin/xdg-open"
PATH="$OPEN_DIR/bin:$PATH" out/linux_open_test "$OPEN_DIR"
