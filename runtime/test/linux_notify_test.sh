#!/bin/sh
# Builds test/linux_notify_test.cpp with platform/linux/os.cpp and runs it twice against a fake
# notify-send: a current one, and an old one without --action (Linux only).
set -e
cd "$(dirname "$0")/.."
mkdir -p out
. test/sanitize.inc
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Iplatform/linux/include test/linux_notify_test.cpp platform/linux/os.cpp -ldl -pthread -o out/linux_notify_test
fake=$(mktemp -d)
trap 'rm -rf "$fake"' EXIT
cat > "$fake/notify-send" <<'FAKE'
#!/bin/sh
if [ "$1" = "--help" ]; then
    [ -n "$FAKE_OLD" ] && echo "  -u, --urgency=LEVEL" || echo "  -A, --action=[NAME=]Text..."
    exit 0
fi
# shown until somebody closes it: FAKE_HOLD is a file that is there as long
case "$*" in *--action*) while [ -n "$FAKE_HOLD" ] && [ -e "$FAKE_HOLD" ]; do sleep 0.05; done; [ -n "$FAKE_CLICK" ] && echo default ;; esac
echo "$*" >> "$FAKE_LOG"
FAKE
chmod +x "$fake/notify-send"
export FAKE_LOG="$fake/log" PATH="$fake:$PATH"
out/linux_notify_test
FAKE_OLD=1 out/linux_notify_test old
