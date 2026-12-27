#!/bin/sh
# Builds test/linux_spawn_test.cpp with platform/linux/os.cpp and runs it with a fake program that
# reports whether fd 77 reached it (Linux only).
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
mkdir -p out
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Ithird_party/json -Iplatform/linux/include test/linux_spawn_test.cpp \
    platform/linux/os.cpp -ldl -pthread -o out/linux_spawn_test
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
# test -e stats the path; it doesn't open a directory, so the seccomp filter leaves it alone.
printf '#!/bin/sh\nif [ -e /proc/self/fd/77 ]; then s=open; else s=closed; fi\necho "$2 77=$s" > "$1.tmp"\nmv "$1.tmp" "$1"\n' > "$dir/prog"
chmod +x "$dir/prog"
# Launchers that make a support report, or don't (os_support_report).
launcher() { printf '#!/bin/sh\n%s\n' "$2" > "$dir/$1"; chmod +x "$dir/$1"; }
launcher good '[ "$*" = "--doctor --share" ] && printf "Cinder support report\\nSystem: Linux (x86_64)\\n"'
launcher failed 'echo "Cinder support report"; echo "System: Linux"; exit 1'
launcher other 'echo "Welcome to /home/alice"'
launcher endless 'echo "Cinder support report"; while :; do echo "System: Linux System: Linux System: Linux System: Linux"; done'
out/linux_spawn_test "$dir" "$dir/prog"
