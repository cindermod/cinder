// ui/themes.cpp: the colours of the theme on screen for plugins (themes_look, themes_colour), without Phoenix. They are those
// Discord draws with, the listeners hear of each change once, and a theme that can't be read gives none.
// Phoenix's functions, MinHook and the UI thread's queue are stand-ins.
// Run from runtime/: sh test/theme_colours_test.sh, or test\theme_colours_test.cmd
#include "ui/themes.cpp"
#include <cstdio>

static int g_checks = 0, g_failed = 0;
static const char* g_case = "";
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s: %s\n", g_case, what); }
}

// ---- Phoenix: four built-in themes, the current one, and what resolves it
struct Def { alignas(16) uint8_t b[0xd00]; };
struct alignas(16) Held { uint64_t count, pad; uint32_t t[200]; };
struct Mana { uint64_t def_tag; uint8_t* def; uint64_t tag; uint8_t* table; };
static Def g_defs[4];
static Held g_arcs[64];
static int g_arc_n = 0;
static Mana g_mana;
static bool g_gradient = false;
static int g_currents = 0;   // how often Discord was asked for its theme
static uint8_t* fake_current(void*) { g_currents++; return (uint8_t*)&g_mana; }
static uint8_t* fake_builtin(uint32_t id) { return g_defs[id].b; }
static uint64_t* fake_resolve(uint64_t* out, uint8_t* theme) {
    uint8_t* def = ((Mana*)theme)->def;
    out[0] = 0; out[1] = (uint64_t)(def + 0x60);
    if (g_gradient) {
        Held& a = g_arcs[g_arc_n++ % 64];
        a.count = 1;
        memcpy(a.t, def + 0x60, sizeof a.t);
        a.t[5] ^= 0x01010100;   // a colour is mixed in
        out[0] = 2; out[1] = (uint64_t)&a;
    }
    return out;
}
static void fake_app(void*) {}
static std::string g_blob;

// ---- what themes.cpp calls
void vp_log(const char*, ...) {}
uint8_t* cinder_symbol_opt(const char* n) {
    std::string s = n;
    return s == "theme_current" ? (uint8_t*)&fake_current : s == "theme_resolve" ? (uint8_t*)&fake_resolve : s == "theme_rebuild_derived" ? (uint8_t*)&fake_app :
           s == "app_refresh_windows" ? (uint8_t*)&fake_app : s == "theme_builtin" ? (uint8_t*)&fake_builtin : s == "theme_tokens_json" ? (uint8_t*)g_blob.data() : nullptr;
}
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
nlohmann::json cinder_setting(const char*, const char*) { return nullptr; }
bool cinder_setting_set(const char*, const char*, const nlohmann::json&) { return true; }
std::wstring native_page_cinder_dir() { return {}; }   // no folder of theme files
void native_page_request_redraw() {}
static Resolve g_detour = nullptr;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_detour = (Resolve)detour; *orig = target; return MH_OK; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
static std::vector<std::function<void(const void*, void*, void*)>> g_queue;
static bool g_no_ui = false;   // no way to the UI thread
bool modal_run_ui(std::function<void(const void*, void*, void*)> fn) { if (!g_no_ui) g_queue.push_back(std::move(fn)); return !g_no_ui; }
void plat::start_thread(size_t, std::function<void()> fn) { fn(); }

// ---- the test
constexpr int kColor = 7, kBorder = 59, kText = 199;   // some colours' places
constexpr uint32_t kMine = 0x112233ff;
static uint32_t own(int b, int i) { return 0x40000000u | (uint32_t)(b << 20 | i << 8) | 0xff; }
static int g_app = 0, g_told = 0;
static uint32_t seen(const char* name) { uint32_t c = 0; return themes_colour(name, &c) ? c : 0; }
static void reset(const char* name, bool gradient, bool theme_on) {
    g_case = name;
    g_tables.clear(); g_tokens.clear(); g_token_idx.clear(); g_header.clear(); g_plugin_over.clear();
    for (auto& d : g_defaults) d.clear();
    g_screen = nullptr; g_theme_app = nullptr; g_ready = false; g_start = S_LOOK; g_builtins_done = false; g_sure = 0; g_detour = nullptr; g_resolve_orig = nullptr;
    g_look = kLooks; g_seen.clear(); g_told = 0; g_queue.clear(); g_gradient = gradient;
    for (int b = 0; b < 4; b++) {
        for (int i = 0; i < 200; i++) ((uint32_t*)(g_defs[b].b + 0x60))[i] = own(b, i);
        g_defs[b].b[0xc24] = (uint8_t)b;
    }
    g_mana = {0, g_defs[3].b, 0, nullptr};   // "darker"
    if (theme_on) g_plugin_over["a"][0] = {{kColor, kMine}};
}
// Discord makes its theme: through the hook if it is in.
static void discord() {
    uint64_t out[5] = {};
    (g_detour ? g_detour : &fake_resolve)(out, (uint8_t*)&g_mana);
    g_mana.tag = out[0]; g_mana.table = (uint8_t*)out[1];
}
// Something with a theme of its own opens, as a picture shown large: Discord resolves that one and goes on with its own.
static void large_view(int base, bool gradient) {
    Mana its{0, g_defs[base].b, 0, nullptr};
    uint64_t out[5] = {};
    const bool was = g_gradient;
    g_gradient = gradient;
    g_detour(out, (uint8_t*)&its);
    g_gradient = was;
}
static void between_frames() { auto q = std::move(g_queue); g_queue.clear(); for (auto& f : q) f(nullptr, &g_app, nullptr); }
static void frame() { between_frames(); themes_look(&g_app); themes_first_frame(&g_app); }
static uint32_t shown(int i) { return table_of(g_mana.tag, g_mana.table)[i]; }

int main() {
#ifdef __linux__
    cinder_fault_handler_install();
#endif
    g_blob = "{\"colors\": {";
    for (int i = 0; i < 200; i++) {
        char name[32], b[80];
        snprintf(name, sizeof name, "%c-%03d", i < kBorder ? 'a' : 'n', i);   // sorted, as Discord's
        const char* n = i == kBorder ? "border-normal" : i == kText ? "text-default" : name;
        snprintf(b, sizeof b, "%s\"%s\": \"#%06x\"", i ? ", " : "", n, own(0, i) >> 8);
        g_blob += b;
    }
    g_blob += "}}";

    themes_on_colours([] { g_told++; });
    themes_on_colours([] {});
    for (bool hook_first : {true, false})
        for (bool gradient : {false, true}) {
            reset(hook_first ? gradient ? "hook first, gradient" : "hook first" : gradient ? "Discord first, gradient" : "Discord first", gradient, true);
            check(!seen("text-default"), "no colours before the start");
            if (hook_first) { themes_init(nullptr); discord(); } else { discord(); themes_init(nullptr); }
            check(themes_ready(), "(themes work)");
            check(!seen("text-default") && !g_told, "none before a frame");
            frame();
            check(seen("text-default") == shown(kText) && seen("a-007") == shown(kColor), "with the first frame: Discord's");
            check(seen("a-007") == kMine, "and what Cinder changed in them");
            check(seen("text-normal") == shown(kText) && seen("text-primary") == shown(kText) && seen("background-modifier-accent") == shown(kBorder),
                  "older names and those of the web client");
            check(!seen("no-such-colour") && !seen("") && !seen("--text-default"), "none for a name nobody knows");
            frame(); frame();   // the start is over, with its repaint
            const int told = g_told, asked = g_currents;
            check(told >= 1 && told <= 2, "told");
            for (int i = 0; i < 100; i++) frame();
            check(g_told == told && g_currents == asked, "nothing happened: not told, and Discord isn't even asked");

            discord(); frame();
            check(g_told == told, "the same theme made again: looked at, not told");
            g_mana.def = g_defs[1].b; discord();
            check(seen("text-default") == own(3, kText), "(nothing in the middle of a switch)");
            themes_look(&g_app);
            check(seen("text-default") == own(1, kText) && seen("a-007") == own(1, kColor) && g_told == told + 1, "light: there before the next frame, told once");
            themes_set_plugin_colors("b", {}, {{"text-default", 0x778899ff}});
            frame(); frame();
            check(seen("text-default") == 0x778899ff && g_told == told + 2, "a theme's colour goes in");
            themes_set_plugin_colors("b", {}, {});
            frame(); frame();
            check(seen("text-default") == own(1, kText) && g_told == told + 3, "and out");
            themes_look(nullptr);
        }

    // What a page is drawn with goes into the table that Discord draws with, whichever it resolved last.
    for (bool gradient : {false, true})
        for (bool other : {false, true}) {
            reset(gradient ? "after a large picture, gradient" : "after a large picture", gradient, true);
            themes_init(nullptr); discord(); frame(); frame();
            auto lent = [] { ThemesDrawWith colour("text-default", 0x556677ff); return shown(kText); };
            check(lent() == 0x556677ff && shown(kText) == own(3, kText), "(a page's colour, and Discord's again)");
            large_view(0, other);
            check(lent() == 0x556677ff, "in the same frame");
            check(themes_on_screen("text-default") == shown(kText), "and the colour on the screen is the page's");
            for (int i = 0; i < 3; i++) frame();
            check(lent() == 0x556677ff && shown(kText) == own(3, kText), "and after it is closed");
            check(g_screen == table_of(g_mana.tag, g_mana.table) && g_last_base == 3, "the theme on the screen is known again");
            check(own(0, kText) == ((uint32_t*)(g_defs[0].b + 0x60))[kText], "the other table is left alone");
            g_mana.def = g_defs[1].b; discord();
            check(lent() == 0x556677ff && shown(kText) == own(1, kText), "light, at once");
            const Mana was = g_mana;
            g_mana.def = g_defs[2].b; g_mana.tag = 0; g_mana.table = g_defs[2].b + 0x60;   // a window with a theme of its own draws
            check(lent() == 0x556677ff && shown(kText) == own(2, kText), "another window's own");
            g_mana = was;
            check(lent() == 0x556677ff, "and the first one's");
        }

    // A plugin's colours for the darker theme: instead of its dark ones, which the others keep.
    reset("colours for darker", false, false);
    themes_init(nullptr); discord(); frame(); frame();
    const nlohmann::json own_colours = nlohmann::json::parse(themes_defaults_json());
    check(own_colours.contains("darker") && own_colours["darker"][kText] == own(3, kText) && own_colours["light"][kText] == own(1, kText), "darker's own colours are told, as light's");
    themes_set_plugin_colors("b", {{"text-default", 0x111111ff}, {"a-007", 0x222222ff}}, {}, {{"text-default", 0x333333ff}});
    frame(); frame();
    check(seen("text-default") == 0x333333ff && seen("a-007") == own(3, kColor), "darker: only its own");
    check(nlohmann::json::parse(themes_defaults_json())["darker"][kText] == own(3, kText), "and Discord's are still told");
    g_mana.def = g_defs[2].b; discord(); frame(); frame();
    check(seen("text-default") == 0x111111ff && seen("a-007") == 0x222222ff, "midnight: the dark ones");
    themes_set_plugin_colors("b", {{"text-default", 0x111111ff}}, {});
    g_mana.def = g_defs[3].b; discord(); frame(); frame();
    check(seen("text-default") == 0x111111ff, "darker without its own: the dark ones");
    themes_set_plugin_colors("b", {}, {}, {});
    frame(); frame();
    check(seen("text-default") == own(3, kText), "cleared");

    reset("Reload Themes without a way to the UI thread", false, true);
    themes_init(nullptr); discord(); frame(); frame();
    check(seen("a-007") == kMine, "(coloured)");
    g_plugin_over.clear();   // as a theme file that is gone
    g_no_ui = true; themes_reload(); g_no_ui = false;
    themes_look(&g_app);
    check(seen("a-007") == own(3, kColor), "with the next frame all the same");

    for (bool gradient : {false, true}) {
        reset("the tables lie elsewhere", gradient, true);
        for (auto& d : g_defs) memmove(d.b + 0x64, d.b + 0x60, 199 * 4);
        themes_init(nullptr); discord(); frame(); frame();
        check(!seen("text-default") && !seen("a-007") && !g_told, "no colours, nobody told");
    }
    reset("a handle nobody knows", false, false);
    themes_init(nullptr); discord(); frame(); frame();
    const uint32_t before = seen("text-default");
    const int told = g_told;
    g_mana.tag = 7; g_look = kLooks;
    themes_look(&g_app);
    check(before && seen("text-default") == before && g_told == told, "the colours stay as they were");
    reset("a theme that can't be read", false, false);
    themes_init(nullptr); discord();
    uint8_t* const table = g_mana.table;
    g_mana.table = (uint8_t*)8;
    themes_look(&g_app);
    check(!seen("text-default") && !g_told, "no crash and no colours");
    g_mana.table = table;
    themes_look(&g_app);
    check(seen("text-default") == shown(kText) && g_told == 1, "a later frame can read it: there, told once");
    g_mana.table = (uint8_t*)8; g_look = kLooks;
    for (int i = 0; i < 2 * kLooks; i++) themes_look(&g_app);
    const int asked = g_currents;
    themes_look(&g_app);
    check(g_look == 0 && g_currents == asked && seen("text-default"), "never readable: not asked for ever, the old colours stay");

    // A page's picture that is ready while Discord starts: its pages are drawn again as soon as a window can do it, once.
    reset("a page's picture at the start", false, true);
    themes_init(nullptr); discord(); frame(); frame();
    check(g_queue.empty(), "(nothing is asked for)");
    g_no_ui = true;
    themes_page_picture(std::make_shared<const std::string>("a picture"), "", false);
    themes_first_frame(&g_app);
    check(g_queue.empty() && g_picture_waits, "no window yet: it isn't forgotten");
    g_no_ui = false;
    themes_first_frame(&g_app);
    check(g_queue.size() == 1, "asked for with the next frame");
    themes_first_frame(&g_app);
    check(g_queue.size() == 1, "and not with each one");
    g_queue.clear();                         // no window took it in time
    Sleep(2600);
    themes_first_frame(&g_app);
    check(g_queue.size() == 1, "asked for again");
    between_frames();
    check(!g_picture_waits, "drawn");
    Sleep(2600);
    themes_first_frame(&g_app);
    check(g_queue.empty(), "and that was it");

    printf("theme_colours_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
