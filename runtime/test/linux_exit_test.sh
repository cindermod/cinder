#!/bin/sh
# platform/linux/exit.cpp: a library with it keeps its globals when the program ends, also those inside functions, and its
# atexit() still runs. The program and other libraries aren't touched. Run from runtime/: sh test/linux_exit_test.sh (Linux only)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-exit-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
cat >"$dir/lib.cpp" <<'CPP'
#include <cstdio>
#include <cstdlib>
struct Says { const char* what; ~Says() { printf("%s: %s is gone\n", NAME, what); } };
static Says g_one{"a global"}, g_two[2] = {{"a list's first"}, {"a list's second"}};
extern "C" __attribute__((visibility("default"))) void RUN() {
    static Says in_function{"a function's own"};
    atexit([] { printf("%s: atexit\n", NAME); });
}
CPP
echo 'extern "C" void cinder(); extern "C" void other(); int main() { cinder(); other(); }' >"$dir/main.cpp"
lib() { ${CXX:-c++} -std=c++20 -O1 -Wall -Wextra -fPIC -shared -fvisibility=hidden "-DNAME=\"$1\"" "-DRUN=$1" "$dir/lib.cpp" $2 -o "$dir/lib$1.so"; }
lib cinder platform/linux/exit.cpp
lib other ""
${CXX:-c++} "$dir/main.cpp" -L"$dir" -lcinder -lother "-Wl,-rpath,$dir" -o "$dir/main"
"$dir/main" | LC_ALL=C sort >"$dir/got"
cat >"$dir/want" <<'WANT'
cinder: atexit
other: a function's own is gone
other: a global is gone
other: a list's first is gone
other: a list's second is gone
other: atexit
WANT
LC_ALL=C sort "$dir/want" | diff - "$dir/got" && echo "ok"
