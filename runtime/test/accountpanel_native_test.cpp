// The account panel's right-click layer without Phoenix: the panel's card call (user_panels_child,
// ui/ui_inject.cpp), the layer's listener (ui/click_actions.cpp) and the click id JS gets, run
// together. Phoenix's elements, its hover test and the symbols are stubbed below.
// Built twice, as both files keep their state in unnamed namespaces: with ACCOUNTPANEL_CLICKS it is
// click_actions.cpp and its stubs, without it ui_inject.cpp and the checks.
// At the end the chat bar's buttons, from the same file: what counts as working without the gift button's hook. And the
// server list's items, which give Cinder's windows the Window where the list's own render doesn't get it.
//   sh test/accountpanel_native_test.sh   (from runtime/; Linux)
#include <algorithm>
#include <cstdint>
#include <set>
#include <string>
#include <vector>

struct Pushed { void* data; const void* const* vtable; size_t list; };
extern std::vector<Pushed> g_pushed;
extern bool t_hovered;
extern uint8_t g_inter[0x400];   // the layer's Interactivity
void test_clicks_on(bool on);
extern const size_t kTestPropagate;

#ifdef ACCOUNTPANEL_CLICKS
#include "ui/click_actions.cpp"

const size_t kTestPropagate = kAppPropagate;
static void __fastcall push_stub(void* vec, void* data, const void* vtable) {
    g_pushed.push_back({data, (const void* const*)vtable, (size_t)((uint8_t*)vec - g_inter)});
}
static bool __fastcall hovered_stub(const void*, void*) { return t_hovered; }
void test_clicks_on(bool on) {
    g_push = on ? &push_stub : nullptr;
    g_fn[S_HOVERED] = (uint8_t*)&hovered_stub;
}
#else
#include "ui/ui_inject.cpp"
#include "ui/grey_images.h"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)
#include <cstdarg>
#include <cstdio>

static int g_bad = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_bad++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

std::vector<Pushed> g_pushed;
bool t_hovered = true;
uint8_t g_inter[0x400];
static std::vector<std::string> g_order, g_logs;
static bool g_ready_stub = true, g_overlay_ok = true;
static float g_height = 0;
static void* g_overlay_div = nullptr;

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID, LPVOID* orig) { *orig = target; return MH_OK; }
extern "C" MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
static std::set<std::string> g_builders;   // the chat bar's buttons that the map has
static void* button_stub(void* out, void*, void*, void*, uint64_t);
uint8_t* cinder_symbol_opt(const char* name) { return g_builders.count(name) ? (uint8_t*)&button_stub : nullptr; }
int64_t cinder_field(const char*, int64_t v) { return v; }
static int64_t g_rail_cx = 0;   // the map's rail_render_cx, 0 not in it
int64_t cinder_field_opt(const char* name, int64_t absent) { return g_rail_cx && !strcmp(name, "rail_render_cx") ? g_rail_cx : absent; }
uint8_t* cinder_exe_base() { return nullptr; }
bool cinder_plugin_enabled(const char*, bool d) { return d; }
bool cinder_setting_bool(const char*, const char*, bool d) { return d; }
unsigned cinder_settings_generation() { return 1; }
void* cinder_near_slot(void*) { return nullptr; }
short cinder_key_state(int) { return 0; }   // no key is held
bool cinder_write_code(uint8_t*, const uint8_t*, size_t) { return false; }
static std::vector<std::pair<void*, void*>> g_captured;
void modal_capture(void* window, void* app) { g_captured.push_back({window, app}); }
bool modal_redraw_pane() { return false; }
bool modal_redraw_rail() { return false; }
void modal_redraw_front() {}
void modal_redraw_front_from_event() {}
void modal_redraw_note_pane(void*) {}
bool message_top_install(uint8_t*) { return true; }
bool native_page_ready() { return g_ready_stub; }
bool native_page_press(uint64_t, int) { return false; }
bool native_page_hover(uint64_t, bool) { return false; }
void native_page_request_redraw() {}
void native_page_request_page_redraw() {}
bool native_div_background(uint8_t*, uint32_t) { return false; }
bool grey_images_install() { return false; }   // no picture is drawn here
bool grey_images_ready() { return false; }
bool grey_images_wrap(void*, uint64_t, GreyImages, std::vector<GreyAttachment>) { return false; }
bool grey_images_mouse(uint64_t, float, float, bool) { return false; }
bool native_page_wrap(void*, void (*)(uint8_t*, void*), void*) { return false; }
bool native_page_wrap_bottom(void*, float, void (*)(uint8_t*, void*), void*) { CHECK(!"the panel must not be wrapped"); return false; }
size_t native_div_bytes() { return 0x88; }
bool native_div_wrap_column(void*) { return false; }
void* native_alloc(size_t, size_t) { return nullptr; }
bool native_tree_wrap(void* any, const nlohmann::json& node, bool after, void (*click)(uint8_t* div, uint64_t id),
                      bool horizontal) { g_order.push_back("slot"); return true; }
bool tooltip_host(void* sret) { return false; }
void tooltip_host_skipped() {}
std::string cinder_js_message_click(uint64_t message_id, int clicks, const std::string& keys) { return {}; }
ULONGLONG WINAPI GetTickCount64() { return 1; }
bool native_tree_build(const nlohmann::json&, void*, void (*)(uint8_t*, uint64_t)) { g_order.push_back("build"); return true; }
bool native_div_append(void*, void*) { g_order.push_back("slot"); return true; }
bool native_div_overlay_bottom(void* div, float height, void (*decorate)(uint8_t*, void*), void* ctx) {
    if (!g_overlay_ok) return false;
    g_order.push_back("layer");
    g_overlay_div = div;
    g_height = height;
    alignas(16) uint8_t o[0x88] = {};
    *(uint8_t**)(o + 8) = g_inter;
    decorate(o, ctx);
    return true;
}

static uint8_t g_out[0x88], g_host[0x88], g_card[0x40];
static void* card_stub(void* out, void* host, void* card) {
    g_order.push_back("card");
    CHECK(out == g_out && host == g_host && card == g_card);
    return out;
}
static void frame() {
    g_order.clear();
    g_pushed.clear();
    CHECK(user_panels_child(g_out, g_host, g_card) == g_out);
}

static std::vector<std::pair<uint64_t, int>> g_clicks;
// A mouse press on the layer: what JS got, and whether it stopped there.
static bool press(uint8_t button, uint8_t phase = 0) {
    alignas(8) uint8_t ev[0x20] = {}, app[0x1000];
    memset(app, 1, sizeof app);
    ev[8] = 1;
    ev[0x10] = button;
    g_clicks.clear();
    using call_t = void(__fastcall*)(void*, uint8_t*, uint8_t, void*, void*, void*);
    ((call_t)g_pushed.at(0).vtable[3])(g_pushed[0].data, ev, phase, nullptr, nullptr, app);
    return app[kTestPropagate] == 0;
}

// The chat bar: the gift button's hook starts each pass. With the others alone the slot comes once, and never again.
static void* button_stub(void* out, void*, void*, void*, uint64_t) { *(void**)out = out; return out; }
static int bars_with_slot(const std::set<std::string>& builders) {
    std::fill(std::begin(g_chat_hooked), std::end(g_chat_hooked), nullptr);
    std::fill(std::begin(g_chat_orig), std::end(g_chat_orig), nullptr);
    t_chat_placed = false;
    g_builders.clear();
    for (const std::string& b : builders) g_builders.insert("ui_site_chatbar_" + b);
    ui_inject_install(nullptr);
    g_order.clear();
    alignas(16) uint8_t out[0x40], pane[0x10] = {};    // (a pane without a channel)
    for (int bar = 0; bar < 3; bar++)
        for (int k = 0; k < kChatKindCount; k++)
            if (g_chat_orig[k]) ((ChatFn)chat_hook_for(k))(out, pane, nullptr, nullptr, 0);
    return (int)std::count(g_order.begin(), g_order.end(), "slot");
}
static_assert(draft_matches(15, 15, 0) && draft_matches(15, 15, kPendingTtlMs));
static_assert(!draft_matches(15, 15, kPendingTtlMs + 1));
static_assert(!draft_matches(15, 16, 0) && !draft_matches(0, 0, 0) && !draft_matches(15, 0, 0));

static void chat_bar() {
    ui_inject_set("chatbar-buttons", "{}");
    static uint8_t there;       // the rest of what writing the message box takes
    const auto writes = [] { g_set_text = (SetTextFn)&there; g_update_entity = (UpdateEntityFn)&there; g_handle_clone = (HandleCloneFn)&there;
                             g_weak_drop = (WeakDropFn)&there; g_entity_read = (EntityReadFn)&there; return ui_inject_can_write_draft(); };
    CHECK(bars_with_slot({"gift", "gif", "sticker", "emoji", "apps", "send"}) == 3 && ui_inject_site_on("chatbar") && writes());
    CHECK(bars_with_slot({"gift"}) == 3 && ui_inject_site_on("chatbar") && writes());
    CHECK(bars_with_slot({"gif", "sticker", "emoji", "apps", "send"}) == 1 && !ui_inject_site_on("chatbar") && !writes());
    CHECK(bars_with_slot({}) == 0 && !ui_inject_site_on("chatbar") && !writes());
    CHECK(bars_with_slot({"gift", "send"}) == 3 && writes());
    cinder_features_not_in({(void*)&button_stub});     // queued, and then not written
    CHECK(!ui_inject_site_on("chatbar") && !ui_inject_can_write_draft());
}

static void* rail_item_stub(void* out, void*, void*, void*, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t) { return out; }
static void rail_item_window() {
    uint8_t window, app, rail[0x400] = {};
    void* cx[2] = {&app, nullptr};
    int out;
    g_orig[0] = &rail_item_stub;
    const auto item = [&](uint64_t w, uint64_t c) {
        g_captured.clear();
        CHECK(site_hook<0>(&out, rail, nullptr, nullptr, 0, 0, w, c, 0, 0, 0, 0) == &out);
        return g_captured.size();
    };
    ui_inject_install(nullptr);
    CHECK(item((uint64_t)&window, (uint64_t)cx) == 0);   // the list's render gives it
    g_rail_cx = 2;
    ui_inject_install(nullptr);
    CHECK(item((uint64_t)&window, (uint64_t)cx) == 1 && g_captured[0].first == &window && g_captured[0].second == &app);
    CHECK(item(0, (uint64_t)cx) == 0 && item((uint64_t)&window, 0) == 0);
    g_rail_cx = 0;
    ui_inject_install(nullptr);
}

int main() {
    using Order = std::vector<std::string>;
    g_cards_child = &card_stub;
    g_click = [](uint64_t id, int button) { g_clicks.push_back({id, button}); };
    test_clicks_on(true);

    frame();   // no plugin wants it: Phoenix's own call alone
    CHECK(g_order == Order{"card"});

    ui_inject_set("account-panel:context", "{}");
    frame();   // after the card, so it lies on top of it
    CHECK((g_order == Order{"card", "layer"}));
    CHECK(g_overlay_div == g_out);
    CHECK(g_height == 64.f);
    CHECK(g_pushed.size() == 1);
    frame();   // built again every frame, logged once
    CHECK(g_pushed.size() == 1);
    CHECK(g_logs.size() == 1 && g_logs[0] == "ui: right-click layer over the account panel's row is in (64 px)");

    CHECK(press(3));   // right: to JS as the id in cinder/ui.js, and stops there
    CHECK(g_clicks.size() == 1 && g_clicks[0].first == 0x7fff0001 && g_clicks[0].second == 2);
    for (int b : {0, 1, 2, 4}) {   // back, forward, left, middle: Phoenix's
        CHECK(!press((uint8_t)b));
        CHECK(g_clicks.empty());
    }
    CHECK(!press(3, 1) && g_clicks.empty());   // the capture phase
    t_hovered = false;                         // elsewhere, or under a modal
    CHECK(!press(3) && g_clicks.empty());
    t_hovered = true;

    ui_inject_set("accountpanel-above", "{\"t\":\"x\"}");
    frame();   // with SpotifyControls: its card first, as before
    CHECK((g_order == Order{"build", "slot", "card", "layer"}));
    ui_inject_set("accountpanel-above", "");

    g_ready_stub = false;
    frame();
    CHECK(g_order == Order{"card"});
    g_ready_stub = true;

    ui_inject_set("account-panel:context", "");   // the plugin stopped
    frame();
    CHECK(g_order == Order{"card"});

    ui_inject_set("account-panel:context", "{}");
    g_overlay_ok = false;
    g_logs.clear();
    frame();
    frame();
    CHECK(g_logs.size() == 1);        // said once
    g_overlay_ok = true;
    frame();
    CHECK(g_order == Order{"card"});  // and not tried again

    chat_bar();
    rail_item_window();

    printf("accountpanel_native_test: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
#endif
