// core/navigate_path.h: the paths __native.navigate takes. Run from runtime/: sh test/navigate_path_test.sh
#include "core/navigate_path.h"

#include <cstdio>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const std::string& what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what.c_str()); }
}

int main() {
    for (const char* p : {"/channels/@me", "/channels/@me/100000000000000001", "/channels/100000000000000001/100000000000000002",
                          "/channels/100000000000000001/100000000000000002/100000000000000003"})
        check(navigate_path_ok(p) && !navigate_user(p), std::string("a channel or message: ") + p);
    for (const char* p : {"", "/", "/channels", "/channels/", "/channels/100000000000000001", "/channels/@me/", "/channels/1/2/3/4", "/channels/1/2/", "/channels/1/x",
                          "/channels/1/../2", "/channels/@me/@me", "/channels/123456789012345678901/1", "/settings", "x/channels/@me", "/users/100000000000000001"})
        check(!navigate_path_ok(p), std::string("no channel: ") + p);
    check(navigate_user("/users/100000000000000001") == 100000000000000001ull, "a user");
    check(navigate_user("/users/18446744073709551615") == UINT64_MAX, "the largest id");
    for (const char* p : {"/users/", "/users", "/users/0", "/users/@me", "/users/12a", "/users/-1", "/users/ 1", "/users/1/", "/users/1/2", "/users/18446744073709551616",
                          "/users/999999999999999999999", "/Users/1", "users/1", "/channels/@me/1"})   // private-check: ok, paths of links
        check(navigate_user(p) == 0, std::string("no user: ") + p);
    printf("navigate paths: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
