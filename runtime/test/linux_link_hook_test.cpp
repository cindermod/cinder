// platform/linux/link_hook.cpp without Phoenix: a link Phoenix opens is kept, dropped or replaced as the
// plugins' onOpenLink says, a replacement with a scheme that isn't allowed is refused, only web links
// are asked about, and the log never has a link in it. Symbols, MinHook and JS are stubbed below.
//   sh test/linux_link_hook_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <functional>
#include <string>
#include <vector>
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

void linux_links_install();
bool cinder_link_hook_on();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static uint8_t g_fn[16];
static bool g_symbol = true;
uint8_t* cinder_symbol_opt(const char* name) { return g_symbol && std::string(name) == "link_open" ? g_fn : nullptr; }
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char b[400];
    va_list a;
    va_start(a, fmt);
    vsnprintf(b, sizeof b, fmt, a);
    va_end(a);
    g_log.push_back(b);
}

using Open = void (*)(void* app, const char* url, size_t len, uint64_t secs, uint32_t nanos);
static Open g_hook = nullptr;
static std::vector<std::string> g_opened, g_desktop, g_asked;   // by Phoenix, by the desktop through Cinder, asked of the plugins
static bool g_rest_same = true;
static void phoenix(void* app, const char* url, size_t len, uint64_t secs, uint32_t nanos) {
    g_opened.push_back(std::string(url, len));
    g_rest_same &= app == (void*)0x77 && secs == 123456789012 && nanos == 999999999;
}
namespace plat { bool open_url(const std::string& url) { g_desktop.push_back(url); return true; } }
static std::string g_answer;
static std::function<void()> g_in_js;
std::string cinder_js_open_link(const std::string& url) {
    g_asked.push_back(url);
    if (g_in_js) g_in_js();
    return g_answer;
}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID detour, LPVOID* orig) { g_hook = (Open)detour; *orig = (void*)&phoenix; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

static void open(const std::string& url) {
    const std::string more = url + "#not part of it";   // Rust's text has no end mark
    g_hook((void*)0x77, more.data(), url.size(), 123456789012, 999999999);
}
using List = std::vector<std::string>;
// Opens url while the plugins answer `answer`: what Phoenix opened, what the desktop got.
static bool gives(const std::string& url, const std::string& answer, const List& opened, const List& desktop) {
    g_opened.clear(); g_desktop.clear(); g_asked.clear();
    g_answer = answer;
    open(url);
    return g_opened == opened && g_desktop == desktop;
}

int main() {
    g_symbol = false;
    linux_links_install();
    CHECK(!g_hook && !cinder_link_hook_on() && g_log.size() == 1 && g_log[0].find("not found on this build") != std::string::npos);
    g_symbol = true;
    linux_links_install();
    CHECK(g_hook && cinder_link_hook_on() && g_log.back() == "links: hook link_open: MH_OK");

    const std::string a = "https://example.com/a?b=c", b = "https://example.org/other";
    CHECK(gives(a, "", {a}, {}) && g_asked == List{a});
    CHECK(gives("HTTP://EXAMPLE.COM/", "", {"HTTP://EXAMPLE.COM/"}, {}) && g_asked.size() == 1);
    CHECK(gives(a, "CANCEL", {}, {}));
    CHECK(gives(a, b, {b}, {}));
    CHECK(gives(a, "spotify:track:1", {}, {"spotify:track:1"}));
    // A replacement that could run something, or isn't a link: the first one opens as it was.
    CHECK(gives(a, "file:///etc/passwd", {a}, {}));
    CHECK(gives(a, "nonsense", {a}, {}));
    CHECK(gives(a, "https://example.org/\"x", {a}, {}));
    // Links that aren't web ones don't go to the plugins.
    CHECK(gives("mailto:alice@example.com", "CANCEL", {"mailto:alice@example.com"}, {}) && g_asked.empty());
    CHECK(gives("https://", "CANCEL", {"https://"}, {}) && g_asked.empty());
    CHECK(gives("", "CANCEL", {""}, {}) && g_asked.empty());
    // A link opened from inside onOpenLink is not asked about again.
    g_in_js = [&] { open(b); };
    CHECK(gives(a, "CANCEL", {b}, {}) && g_asked == List{a});
    g_in_js = nullptr;
    CHECK(gives(a, "CANCEL", {}, {}) && g_asked == List{a});
    CHECK(g_rest_same);

    for (const auto& l : g_log) CHECK(l.find("example") == std::string::npos && l.find("spotify") == std::string::npos && l.find("passwd") == std::string::npos);
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
