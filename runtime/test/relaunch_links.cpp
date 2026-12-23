// The plugins' side of the links in test/relaunch_test.cpp, built into the library it preloads.
#include <cstdlib>
#include "platform/linux/link_spawn.h"

static std::string answer(const std::string& url) {
    if (url.find("spotify.test") != std::string::npos) return "spotify:x";
    if (url.find("stop.test") != std::string::npos) return "CANCEL";
    if (url.find("bad.test") != std::string::npos) return "file:///etc/passwd";
    if (url.find("worse.test") != std::string::npos) return "--help";
    if (url.find("example.com") != std::string::npos) return "";
    abort();   // nobody was to be asked
}
__attribute__((constructor)) static void install() { g_link_asker = &answer; }
