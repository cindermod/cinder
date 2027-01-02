// ui/role_colors.cpp: which role headers of the member list get a plugin's colour once another server is opened. Build and run
// test/role_names_test.sh from runtime/.
#include <cstdio>
#include "ui/role_colors.cpp"

static int g_bad = 0, g_n = 0;
static void check(const char* name, bool ok) { g_n++; if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

static uint64_t g_open = 0;
static bool g_busy = false;
static int g_redraws = 0, g_lists = 0;
static std::string g_list;   // what userColorTexts says
void vp_log(const char*, ...) {}
bool cinder_js_user_color(const char*, uint64_t, uint64_t, int32_t*) { return false; }
bool cinder_js_name_color(const char*, const std::string& name, int32_t* rgb) {
    if (g_busy) return false;
    *rgb = name == "Admins" && g_open == 1 ? 0x112233 : name == "Helpers" && g_open == 2 ? 0x445566 : -1;
    return true;
}
uint64_t cinder_js_open_guild() { return g_open; }
bool cinder_js_user_color_texts(std::string& out) {
    if (g_busy) return false;
    g_lists++, out = g_list;
    return true;
}
void native_page_request_redraw() { g_redraws++; }
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
static ULONGLONG g_now = 10000;
#ifndef _WIN32
ULONGLONG GetTickCount64() { return g_now; }
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
#endif

// A frame with this header in it, as plugins/messageLogger/render.cpp asks; true if it asked for another one.
static int32_t g_rgb;
static bool frame(const std::string& header) {
    const int before = g_redraws;
    g_rgb = role_colors_names() ? role_colors_name("roleHeader", header.data(), header.size()) : -1;
    return g_redraws != before;
}
static void open(uint64_t guild, const char* headers) {
    g_open = guild;
    g_list = std::string("{\"headers\":[") + headers + "]}";
    role_colors_guild_open();
}

int main() {
    open(1, "\"Admins\"");
    frame("Admins");
    check("the first server's header has its colour", g_rgb == 0x112233);
    g_now += 100;
    open(2, "\"Helpers\"");
    check("another server: what is on screen is drawn again", g_redraws > 0);
    frame("Helpers");
    check("its header has its colour at once, not a second later", g_rgb == 0x445566);
    check("nothing more is drawn for it", !frame("Helpers") && !frame("Helpers"));
    int lists = g_lists;
    frame("Helpers");
    check("nor asked within a second", g_lists == lists);

    // JS is still busy with the other server.
    g_now += 100;
    g_busy = true;
    open(1, "\"Admins\"");
    check("JS is busy: no colour yet, and another frame is asked for", frame("Admins") && g_rgb <= 0);
    g_busy = false;
    check("JS has answered: its colour", (frame("Admins"), g_rgb == 0x112233));
    check("and then it is quiet", !frame("Admins"));

    g_now += 100;
    g_busy = true;
    open(2, "\"Helpers\"");
    int frames = 0;
    while (frames < 1000 && frame("Helpers")) frames++;
    check("JS that doesn't answer: the frames end", frames > 10 && frames < 1000);
    g_busy = false;

    // The server is told after the list was drawn: no role of it is known in the first frame.
    g_now += 100;
    frame("Admins");
    open(1, "\"Admins\"");
    g_now += 5000;
    frame("Admins");
    check("roles that came later", g_rgb == 0x112233);
    g_list = "{\"headers\":[\"Admins\",\"New\"]}";
    g_now += 1100;
    check("a new role in the open server: drawn again", frame("New"));

    // The same server all the time: the list is drawn again long after the last answer, just when JS is busy.
    frame("Admins");
    g_now += 60000;
    g_busy = true;
    check("busy long after the last answer: another frame is asked for", frame("Admins") && g_rgb <= 0);
    g_busy = false;
    check("... which has the colour", (frame("Admins"), g_rgb == 0x112233));
    check("... and is the last one", !frame("Admins"));
    g_now += 5000;
    g_busy = true;
    check("busy soon after an answer: the colour stays, no other frame", !frame("Admins") && g_rgb == 0x112233);
    g_now += 60000;
    frames = 0;
    while (frames < 1000 && frame("Admins")) frames++;
    check("busy for long: those frames end too", frames > 10 && frames < 1000);
    g_busy = false;
    frame("Admins");

    g_list = "";
    g_now += 1100;
    frame("Admins");
    const int off = g_redraws;
    role_colors_guild_open();
    check("no plugin colours names: nothing is drawn for a server", g_redraws == off);
    printf("role_names: %d of %d pass\n", g_n - g_bad, g_n);
    return g_bad != 0;
}
