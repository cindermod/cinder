// ui/themes.cpp at a start, without Phoenix: an enabled theme is used whether Cinder's hook or Discord's theme comes first,
// once, and with one repaint at most. Phoenix's functions, MinHook and the UI thread's queue are stand-ins.
// Run from runtime/: test\theme_start_test.cmd
#include <windows.h>
static ULONGLONG g_now = 1000;
#define GetTickCount64() g_now
#include "ui/themes.cpp"
#include <cstdarg>
#include <cstdio>

static int g_checks = 0, g_failed = 0;
static const char* g_case = "";
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s: %s\n", g_case, what); }
}

// ---- Phoenix: four built-in themes, the current one, and what resolves it
struct Def { alignas(16) uint8_t b[0xd00]; };
struct Held { alignas(16) uint64_t count, pad; uint32_t t[200]; };
struct Mana { uint64_t def_tag; uint8_t* def; uint64_t tag; uint8_t* table; };
static Def g_defs[4];
static Held g_arcs[8];
static int g_arc_n = 0;
static Mana g_mana;
static bool g_gradient = false;
static int g_rebuilds = 0, g_refreshes = 0;
static uint8_t* fake_current(void*) { return (uint8_t*)&g_mana; }
static uint8_t* fake_builtin(uint32_t id) { return g_defs[id].b; }
static uint64_t* fake_resolve(uint64_t* out, uint8_t* theme) {
    uint8_t* def = ((Mana*)theme)->def;
    out[0] = 0; out[1] = (uint64_t)(def + 0x60);
    if (g_gradient) {
        Held& a = g_arcs[g_arc_n++ % 8];
        a.count = 1;
        memcpy(a.t, def + 0x60, sizeof a.t);
        a.t[5] ^= 0x01010100;   // a colour is mixed in
        out[0] = 2; out[1] = (uint64_t)&a;
    }
    return out;
}
static void fake_rebuild(void*) { g_rebuilds++; }
static void fake_refresh(void*) { g_refreshes++; }
static std::string g_blob;

// ---- what themes.cpp calls
static std::vector<std::string> g_log;
void vp_log(const char* f, ...) { char b[600]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); g_log.push_back(b); }
uint8_t* cinder_symbol_opt(const char* n) {
    std::string s = n;
    return s == "theme_current" ? (uint8_t*)&fake_current : s == "theme_resolve" ? (uint8_t*)&fake_resolve : s == "theme_rebuild_derived" ? (uint8_t*)&fake_rebuild :
           s == "app_refresh_windows" ? (uint8_t*)&fake_refresh : s == "theme_builtin" ? (uint8_t*)&fake_builtin : s == "theme_tokens_json" ? (uint8_t*)g_blob.data() : nullptr;
}
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
nlohmann::json cinder_setting(const char*, const char*) { return nullptr; }
bool cinder_setting_set(const char*, const char*, const nlohmann::json&) { return true; }
std::wstring native_page_cinder_dir() { return {}; }
void native_page_request_redraw() {}
static Resolve g_detour = nullptr;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_detour = (Resolve)detour; *orig = target; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
static bool g_window = true;
static std::vector<std::function<void(const void*, void*, void*)>> g_queue;
bool modal_run_ui(std::function<void(const void*, void*, void*)> fn) { if (g_window) g_queue.push_back(std::move(fn)); return g_window; }

// ---- the test
constexpr int kColor = 7, kMention = 60;   // two colours' places
constexpr uint32_t kMine = 0x112233ff;
static int g_app = 0;
static void reset(const char* name, bool gradient, bool theme_on) {
    g_case = name;
    g_tables.clear(); g_tokens.clear(); g_token_idx.clear(); g_header.clear(); g_plugin_over.clear();
    g_screen = nullptr; g_ready = false; g_start = S_LOOK; g_builtins_done = false; g_detour = nullptr; g_resolve_orig = nullptr;
    for (auto& t : mention_color::g_theme) t = 0;
    g_log.clear(); g_queue.clear(); g_rebuilds = g_refreshes = 0; g_window = true; g_gradient = gradient; g_now += 100000;
    memset(g_arcs, 0, sizeof g_arcs);
    for (int b = 0; b < 4; b++) {
        for (int i = 0; i < 200; i++) ((uint32_t*)(g_defs[b].b + 0x60))[i] = 0x40000000u | (uint32_t)(b << 20 | i << 8) | 0xff;
        g_defs[b].b[0xc24] = (uint8_t)b;
    }
    g_mana = {0, g_defs[3].b, 0, nullptr};   // "darker"
    if (theme_on) g_plugin_over["a"][0] = {{kColor, kMine}};   // ends up where an enabled file's colours do (compose)
}
// Discord makes its theme: through the hook if it is in.
static void discord() {
    uint64_t out[5] = {};
    (g_detour ? g_detour : &fake_resolve)(out, (uint8_t*)&g_mana);
    g_mana.tag = out[0]; g_mana.table = (uint8_t*)out[1];
}
static void init() { check(themes_init(nullptr), "starts"); }
static void frame() { themes_first_frame(&g_app); }
static void between_frames() { auto q = std::move(g_queue); g_queue.clear(); for (auto& f : q) f(nullptr, &g_app, nullptr); }
static uint32_t shown(int i) { return table_of(g_mana.tag, g_mana.table)[i]; }
static int logged(const char* s) { int n = 0; for (auto& l : g_log) n += l.find(s) != std::string::npos; return n; }

int main() {
    g_blob = "{\"colors\": {";
    for (int i = 0; i < 200; i++) {
        char b[80];
        // sorted: a-000 ... , with the mentions' name in its place
        if (i == kMention) snprintf(b, sizeof b, "%s\"mention-foreground\": \"#cdd7ffff\"", ", ");
        else snprintf(b, sizeof b, "%s\"%c-%03d\": \"#010203ff\"", i ? ", " : "", i < kMention ? 'a' : 'n', i);
        g_blob += b;
    }
    g_blob += "}}";

    for (bool gradient : {false, true}) {
        reset(gradient ? "hook first, gradient" : "hook first", gradient, true);
        init();
        discord();
        check(shown(kColor) == kMine, "the hook writes the colours");
        for (int i = 0; i < 3; i++) { frame(); between_frames(); g_now += 5000; }
        check(shown(kColor) == kMine && g_rebuilds == 0 && g_refreshes == 0, "nothing is done twice");
        check(logged("start: hooked before") == 1 && logged("start:") == 1, "the log says so, once");

        reset(gradient ? "Discord first, gradient" : "Discord first", gradient, true);
        discord();
        init();
        check(shown(kColor) != kMine, "(the colours are Discord's own)");
        frame();
        check(shown(kColor) == kMine, "the first frame has the colours");
        check(g_rebuilds == 0 && g_queue.size() == 1, "no repaint inside a frame, one is asked for");
        frame();
        check(g_queue.size() == 1, "not again with the next frame");
        between_frames();
        check(g_rebuilds == 1 && g_refreshes == 1, "one repaint");
        for (int i = 0; i < 3; i++) { g_now += 5000; frame(); between_frames(); }
        check(g_rebuilds == 1, "and only one");
        check(logged("start: Discord made its theme before") == 1 && logged("start: repainted") == 1 && logged("start:") == 2, "the log says so, once");
        check(mention_color::g_theme[0] >> 8 == shown(kMention) >> 8, "the mentions' colour is known");
        discord();
        check(shown(kColor) == kMine, "a later theme goes through the hook");

        reset(gradient ? "Discord first, no theme on, gradient" : "Discord first, no theme on", gradient, false);
        discord();
        init();
        uint32_t before = shown(kColor);
        for (int i = 0; i < 3; i++) { frame(); between_frames(); g_now += 5000; }
        check(shown(kColor) == before && g_rebuilds == 0, "nothing changes, no repaint");
        check(mention_color::g_theme[0] >> 8 == shown(kMention) >> 8, "the mentions' colour is known all the same");
    }

    reset("frames before the start", false, true);
    discord();
    frame();
    check(g_log.empty() && g_queue.empty(), "wait");
    init();
    g_window = false;
    frame();
    check(shown(kColor) == kMine && g_queue.empty(), "colours without a window to ask");
    g_window = true;
    frame();
    check(g_queue.size() == 1, "asked as soon as there is one");
    g_queue.clear();   // dropped: nothing took it in time
    g_now += 1000; frame();
    check(g_queue.empty(), "not at once again");
    g_now += 2000; frame(); between_frames();
    check(g_rebuilds == 1, "but later");

    reset("Reload Themes before the repaint", false, true);
    discord(); init(); frame();
    themes_apply(&g_app);
    between_frames();
    check(g_rebuilds == 1, "one repaint");

    reset("another base", false, true);
    g_mana.def = g_defs[1].b;   // light: the colours above are for dark ones
    discord(); init(); frame(); between_frames();
    check(shown(kColor) != kMine && g_rebuilds == 0, "a theme for dark leaves light alone");

    printf("theme_start_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
