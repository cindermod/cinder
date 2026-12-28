// ui/navigate.cpp on Linux: a channel's link goes to Phoenix's own handler, on the UI thread, and to the OS when that
// never comes to it. Without Phoenix.
//   sh test/navigate_test.sh   (from runtime/)
#include "ui/navigate.cpp"
#include <cstdio>
#include <cstring>

static std::string g_opened, g_os;
static void* g_with = nullptr;
static bool g_known = false, g_ready = true;
static std::function<void(const void*, void*, void*)> g_run;
static std::function<void()> g_late;
static void phoenix_open(const char* url, size_t len, void* app) { g_opened.assign(url, len); g_with = app; }
void vp_log(const char*, ...) {}
uint8_t* cinder_symbol_opt(const char* name) { return g_known && !strcmp(name, "deep_link_open") ? (uint8_t*)&phoenix_open : nullptr; }
uint8_t* cinder_exe_base() { return nullptr; }
void open_link_later(const std::string& url) { g_os = url; }
bool modal_run_ui_or(std::function<void(const void*, void*, void*)> fn, std::function<void()> late) {
    if (!g_ready) return false;
    g_run = std::move(fn);
    g_late = std::move(late);
    return true;
}

static int g_failed = 0;
#define CHECK(c) do { if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    const std::string link = "discord://-/channels/100000000000000001/100000000000000002";
    int app = 0;
    CHECK(!ui_open_deep_link(link) && !g_run);   // not found on this build: the caller gives it to the OS
    g_known = true;
    CHECK(ui_open_deep_link(link) && g_opened.empty());   // nothing before the UI thread is there
    if (g_run) g_run(nullptr, &app, nullptr);
    CHECK(g_opened == link && g_with == &app && g_os.empty());
    CHECK(!!g_late);
    if (g_late) g_late();   // Phoenix's window was never drawn
    CHECK(g_os == link);
    g_ready = false;
    CHECK(!ui_open_deep_link(link));
    printf("%s\n", g_failed ? "failed" : "all passed");
    return g_failed != 0;
}
