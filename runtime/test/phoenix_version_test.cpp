// Where Cinder reads the version of the Phoenix it runs in (core/phoenix_version.h), on each system, and that anything
// else gives no version instead of a guess.
#include <cstdio>
#include "core/phoenix_version.h"

static int g_n = 0, g_bad = 0;
static void check(const char* name, const std::string& got, const std::string& want) {
    g_n++;
    if (got == want) return;
    g_bad++;
    printf("FAIL %s: \"%s\", not \"%s\"\n", name, got.c_str(), want.c_str());
}

int main() {
    const char* folder = "/home/you/.config/discord/phoenix-2.0.102170/bin/discord-phoenix";
    check("Windows", phoenix_version("phoenix-2.0.102170", ""), "2.0.102170");
    check("macOS", phoenix_version("mac-2.0.102170", ""), "2.0.102170");
    check("Linux, Discord's own folder", phoenix_version("linux-3c7b1c35f689", folder), "2.0.102170");
    check("Linux, no map", phoenix_version("", folder), "2.0.102170");
    check("Linux, another package", phoenix_version("linux-3c7b1c35f689", "/opt/discord-phoenix/bin/discord-phoenix"), "");
    check("Linux, a hash of digits only", phoenix_version("linux-123456789012", "/usr/bin/discord-phoenix"), "");
    check("the nearest folder counts", phoenix_version("", "/a/phoenix-2.0.1/phoenix-2.0.2/bin/x"), "2.0.2");
    check("the program's own name doesn't", phoenix_version("", "/usr/bin/phoenix-2.0.1"), "");
    check("a build still being copied", phoenix_version("", "/a/phoenix-2.0.1.partial/bin/x"), "");
    check("nothing known", phoenix_version("", ""), "");
    check("no folder", phoenix_version("", "discord-phoenix"), "");
    check("macOS without a version", phoenix_version("mac-unknown", "/Applications/Discord.app/Contents/MacOS/Discord"), "");
    for (const char* bad : {"phoenix-", "phoenix-2.0", "phoenix-2.0.", "phoenix-2..1", "phoenix-.0.1", "phoenix-2.0.1.2",
                            "phoenix-2.0.1 ", "phoenix-2.0.x", "phoenix-2.0.1111111111111111111111111111111111", "2.0.102170"})
        check(bad, phoenix_version(bad, ""), "");
    printf("%d checks, %d failed\n", g_n, g_bad);
    return g_bad ? 1 : 0;
}
