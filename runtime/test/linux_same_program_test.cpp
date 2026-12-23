// platform/linux/same_program.h: the program is known by the path the launcher names, also through a folder
// that became a link after the install, and nothing else is.
// Run: sh test/linux_same_program_test.sh (Linux only).
#include <unistd.h>
#include <cstdio>
#include <string>
#include "platform/linux/same_program.h"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main(int argc, char** argv) {   // started as <dir>/moved/app; <dir>/old is a link to <dir>/moved
    if (argc < 2) return 2;
    const std::string dir = argv[1];
    char exe[4096] = {};
    CHECK(readlink("/proc/self/exe", exe, sizeof exe - 1) > 0);
    CHECK(same_program(exe, exe));
    CHECK(same_program(exe, (dir + "/old/app").c_str()));
    CHECK(!same_program(exe, (dir + "/moved/copy").c_str()));   // the same bytes, another file
    CHECK(!same_program(exe, (dir + "/gone").c_str()) && !same_program(exe, dir.c_str()));
    CHECK(!same_program(exe, "") && !same_program(exe, nullptr) && !same_program("", exe));
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
