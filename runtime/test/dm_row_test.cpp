// ui/dm_row.cpp: the plugins' text on a DM's name, and whose name is released when. Build and run test/dm_row_test.sh from
// runtime/. It runs twice: with "view" the render borrows one struct with the row and the DM (dm_row_render_view).
#include <cstdio>
#include <cstdlib>
#include <set>
#include "ui/dm_row.cpp"

static bool g_view = false;
static uint8_t g_byte;
static void* g_detour = nullptr;
static int g_logs = 0, g_captured = 0, g_bad = 0;
static std::string g_text, g_seen;
static u64 g_asked_channel, g_asked_user;
static bool g_renames = false;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

// Phoenix's Arc<str> {strong, weak, text}: g_alive has every one that isn't released.
static std::set<void*> g_alive;
static u64 arc_of(const char* text) {
    const size_t len = strlen(text), size = (16 + len + 7) & ~(size_t)7;
    u64* arc = (u64*)native_alloc(8, size);
    arc[0] = arc[1] = 1;
    memcpy(arc + 2, text, len);
    return (u64)arc;
}
static void phoenix_dealloc(void* p, size_t, size_t) { check("released once", g_alive.erase(p) == 1); free(p); }
static void drop(u64 arc, u64 len) {
    if (--((u64*)arc)[0] == 0 && --((u64*)arc)[1] == 0) phoenix_dealloc((void*)arc, 16 + len, 8);
}
static int g_window, g_app, g_out;
static void* g_context[1] = {&g_app};

// The older render owns the row, and drops its name.
static u64 phoenix_row(u64 out, u64, u64 row, u64 window, u64 cx, u64, u64, u64) {
    u64* name = (u64*)(row + 0x48);
    g_seen = out == (u64)&g_out && window == (u64)&g_window && cx == (u64)g_context ? std::string((char*)name[0] + 16, name[1]) : "?";
    drop(name[0], name[1]);
    return out;
}
// The newer one takes a reference of its own.
static u64 phoenix_view(u64 out, u64 view, u64 window, u64 app) {
    u64* name = (u64*)(view + 0x80);
    const u64 arc = name[0], len = name[1];
    ++*(u64*)arc;
    g_seen = out == (u64)&g_out && window == (u64)&g_window && app == (u64)&g_app ? std::string((char*)arc + 16, len) : "?";
    if (g_renames) {
        drop(name[0], name[1]);
        name[0] = arc_of("renamed");
        name[1] = 7;
    }
    drop(arc, len);
    return out;
}

void* native_alloc(size_t, size_t size) { void* p = calloc(1, size); g_alive.insert(p); return p; }
void vp_log(const char*, ...) { g_logs++; }
void modal_capture(void* window, void* app) { g_captured += window == &g_window && app == &g_app ? 1 : 100; }
uint32_t cinder_deco_gen() { static uint32_t n = 0; return ++n; }   // (nothing is kept between the calls)
void cinder_deco_missed(uint32_t) {}
bool cinder_js_dm_decoration(unsigned long long channel, unsigned long long user, std::string& out) { g_asked_channel = channel, g_asked_user = user, out = g_text; return true; }
bool cinder_js_row_name(unsigned long long, unsigned long long, unsigned long long, const std::string&, std::string&) { return true; }
float ui_inject_dm_height(uint64_t) { return 0; }
void ui_inject_dm(void*, uint64_t) {}
uint8_t* cinder_exe_base() { return &g_byte; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "rust_dealloc")) return (uint8_t*)&phoenix_dealloc;
    return !strcmp(name, g_view ? "dm_row_render_view" : "dm_row_render") ? &g_byte : nullptr;
}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID detour, LPVOID* original) {
    g_detour = detour;
    *original = g_view ? (void*)&phoenix_view : (void*)&phoenix_row;
    return MH_OK;
}
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
#ifndef _WIN32
ULONGLONG GetTickCount64() { return 0; }
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
#endif

static const u64 kChannel = 1ull << 60, kUser = (1ull << 60) + 5;
static u64 g_struct[0x40], g_row[0x20];
// A DM with this name is drawn; what Phoenix still has for its name afterwards.
static std::string draw(const char* name, bool has_user = true) {
    u64* at = g_view ? g_struct + 0x80 / 8 : g_row + 0x48 / 8;
    at[0] = arc_of(name), at[1] = strlen(name);
    if (g_view) g_struct[0x90 / 8] = kChannel, g_struct[0x38 / 8] = has_user, g_struct[0x40 / 8] = kUser;
    else g_struct[0x18 / 8] = kChannel, g_struct[0x28 / 8] = has_user ? kUser : 0;
    g_asked_channel = g_asked_user = 0;
    const u64 r = g_view ? ((view_t)g_detour)((u64)&g_out, (u64)g_struct, (u64)&g_window, (u64)&g_app)
                         : ((fn_t)g_detour)((u64)&g_out, (u64)g_struct, (u64)g_row, (u64)&g_window, (u64)g_context, 0, 0, 0);
    check("Phoenix's answer comes back", r == (u64)&g_out);
    if (!g_view) return "";
    std::string left((char*)at[0] + 16, at[1]);
    check("one reference to the name is left", *(u64*)at[0] == 1 && g_alive.size() == 1);
    drop(at[0], at[1]);
    return left;
}

int main(int argc, char** argv) {
    g_view = argc > 1 && !strcmp(argv[1], "view");
    check("the hook goes in", dm_row_install() && g_detour);
    const std::string kept = g_view ? "Wumpus" : "";

    check("without a plugin's text the name stays", draw("Wumpus") == kept && g_seen == "Wumpus" && g_alive.empty());
    check("the plugins are asked about this DM", g_asked_channel == kChannel && g_asked_user == kUser);
    draw("Group", false);
    check("a group has no user", g_asked_channel == kChannel && g_asked_user == 0);

    g_text = "away";
    check("a text is drawn behind the name, and Phoenix keeps its own", draw("Wumpus") == kept && g_seen == "Wumpus  away");
    check("every name is released", g_alive.empty());
    check("the window and the app are only taken where both are given", g_captured == (g_view ? 0 : 3));
    if (g_view) {
        g_renames = true;
        check("a name that the render put in stays", draw("Wumpus") == "renamed" && g_alive.empty());
        g_renames = false;
    }

    // Something else where the name should be: nothing is touched, now and later.
    u64 no_name[0x40] = {};
    no_name[0x90 / 8] = no_name[0x18 / 8] = kChannel;
    check("no name is found in it", decorate_name((uint8_t*)no_name + 0x80, kChannel, 0).ours == 0 && g_failed);
    draw("Wumpus");
    check("after that the names are left alone", g_seen == "Wumpus" && g_alive.empty());
    printf("dm_row: %s%s\n", g_bad ? "FAILED" : "all pass", g_view ? " (view)" : "");
    return g_bad != 0;
}
