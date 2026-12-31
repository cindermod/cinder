// The account panel's right-click layer without Phoenix: the panel's card call (user_panels_child,
// ui/ui_inject.cpp) and how it gets there on Linux (user_panels_install), the layer's listener (ui/click_actions.cpp) and the click id JS gets, run
// together. Phoenix's elements, its hover test and the symbols are stubbed below.
// Built twice, as both files keep their state in unnamed namespaces: with ACCOUNTPANEL_CLICKS it is
// click_actions.cpp and its stubs, without it ui_inject.cpp and the checks.
// At the end the chat bar's buttons, from the same file: what counts as working without the gift button's hook.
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
static uint8_t* g_panel_call = nullptr;    // user_panels_child_call and user_panels_child, when the scan has them
static uint8_t* g_panel_child = nullptr;
static uint8_t* g_space_symbol = nullptr;  // user_panels_space and rail_height
static uint8_t* g_rail_symbol = nullptr;
static uint8_t* g_hidden_symbol = nullptr; // user_panels_hidden
static std::set<std::string> g_builders;   // the chat bar's buttons that the map has
static void* button_stub(void* out, void*, void*, void*, uint64_t);
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "user_panels_child_call")) return g_panel_call;
    if (!strcmp(name, "user_panels_child")) return g_panel_child;
    if (!strcmp(name, "user_panels_space")) return g_space_symbol;
    if (!strcmp(name, "rail_height")) return g_rail_symbol;
    if (!strcmp(name, "user_panels_hidden")) return g_hidden_symbol;
    return g_builders.count(name) ? (uint8_t*)&button_stub : nullptr;
}
int64_t cinder_field(const char*, int64_t v) { return v; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
uint8_t* cinder_exe_base() { return nullptr; }
bool cinder_plugin_enabled(const char*, bool d) { return d; }
bool cinder_setting_bool(const char*, const char*, bool d) { return d; }
unsigned cinder_settings_generation() { return 1; }
static uint8_t* g_near = nullptr;
static bool g_write_ok = true;
static size_t g_written = 0;
void* cinder_near_slot(void*) { return g_near; }
short cinder_key_state(int) { return 0; }   // no key is held
bool cinder_write_code(uint8_t* p, const uint8_t* src, size_t n) {
    g_written = n;
    if (g_write_ok) memcpy(p, src, n);
    return g_write_ok;
}
void modal_capture(void*, void*) {}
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

// The panel's card call in the forms a build can have it in, among bytes that must stay as they are.
static void install_checks() {
    static uint8_t text[0x40], thunk[0x40], callee[0x10], other[0x10];
    static uint8_t* pointer = callee;
    const auto call = [](std::initializer_list<uint8_t> op, const void* to) {   // op, then rel32 to `to`
        memset(text, 0xcc, sizeof text);
        memset(thunk, 0, sizeof thunk);
        std::copy(op.begin(), op.end(), text + 0x10);
        const int32_t rel = (int32_t)((const uint8_t*)to - (text + 0x10 + op.size() + 4));
        memcpy(text + 0x10 + op.size(), &rel, 4);
        g_written = 0;
        g_cards_child = nullptr;
    };
    const auto same = [] { uint8_t before[sizeof text]; memcpy(before, text, sizeof text); const bool on = user_panels_install(text); return !on && !memcmp(before, text, sizeof text) && !g_cards_child; };
    const auto patched = [](size_t bytes) {   // `call thunk`, a nop for a sixth byte, nothing else; thunk: movabs rax, user_panels_child; jmp rax
        void* to = nullptr;
        int32_t rel = 0;
        memcpy(&to, thunk + 2, 8);
        memcpy(&rel, text + 0x11, 4);
        return g_written == bytes && text[0xf] == 0xcc && text[0x10] == 0xe8 && (uintptr_t)text + 0x15 + rel == (uintptr_t)thunk &&
               (bytes == 5 || text[0x15] == 0x90) && text[0x10 + bytes] == 0xcc && thunk[0] == 0x48 && thunk[1] == 0xb8 &&
               to == (void*)&user_panels_child && thunk[10] == 0xff && thunk[11] == 0xe0 && (void*)g_cards_child == callee;
    };
    g_panel_call = text + 0x10;
    g_panel_child = callee;
    g_near = thunk;
    call({0xe8}, callee);
    CHECK(user_panels_install(text) && patched(5));
    call({0x67, 0xe8}, callee);
    CHECK(user_panels_install(text) && patched(6));
    call({0xff, 0x15}, &pointer);
    CHECK(user_panels_install(text) && patched(6));

    // Not the call that the scan saw, or no way to change it: the code stays as it is.
    g_logs.clear();
    pointer = other;
    g_cards_child = nullptr;
    CHECK(same());                       // (patched already: a call to the thunk)
    call({0xff, 0x15}, &pointer);
    CHECK(same());
    pointer = callee;
    call({0xe8}, other);
    CHECK(same());
    call({0xff, 0x25}, &pointer);        // a jump through the pointer
    CHECK(same());
    call({0xff, 0x15}, &pointer);
    g_near = nullptr;
    CHECK(same());
    g_near = text + (3ll << 30);         // more than a call reaches
    CHECK(same());
    g_near = thunk;
    g_panel_child = nullptr;
    CHECK(same());
    g_panel_child = callee;
    g_panel_call = nullptr;
    CHECK(same());
    CHECK(g_written == 0 && g_logs.size() == 8);   // each said why
    g_panel_call = text + 0x10;
    g_write_ok = false;
    call({0xff, 0x15}, &pointer);
    CHECK(!user_panels_install(text) && text[0x10] == 0xff);
    g_write_ok = true;
    g_logs.clear();
}

// The room below the lists: as much as Discord wants, and the slot's card more.
static float space_stub(float panel) { return panel + 19; }
static float rail_stub(void* view, void* window, void* app) { return view && window && app && view != window && window != app ? 1200.f : -1.f; }
static bool g_no_panel = false;            // a page without the panel
static void *g_asked_view = nullptr, *g_asked_app = nullptr;
static bool hidden_stub(void* view, void* app) { g_asked_view = view; g_asked_app = app; return g_no_panel; }
static void space_checks() {
    int view, window, app;
    const auto more = [&] {   // the same above both
        const float column = panel_space(58) - 77, rail = 1200 - rail_height(&view, &window, &app);
        CHECK(column == rail);
        return column;
    };
    const auto with = [&](const char* node) { ui_inject_set("accountpanel-above", node); return more(); };
    g_logs.clear();
    panel_space_install();
    CHECK(g_logs.size() == 2 && !g_panel_space && !g_rail_height);   // not in the map: said, and nothing hooked
    g_logs.clear();
    g_space_symbol = (uint8_t*)&space_stub;
    g_rail_symbol = (uint8_t*)&rail_stub;
    panel_space_install();
    CHECK(g_logs.size() == 1 && g_panel_space == &space_stub && !g_rail_height);   // where there is no panel is unknown
    g_logs.clear();
    g_hidden_symbol = (uint8_t*)&hidden_stub;
    panel_space_install();
    CHECK(g_logs.empty() && g_panel_space == &space_stub && g_rail_height == &rail_stub);
    CHECK(more() == 0);
    CHECK(with(R"({"t":"div","dir":"col","st":{"h":164,"m":[0,0,8,0]},"c":[{"t":"text","s":"0:31"}]})") == 172);
    CHECK(with(R"({"t":"div","dir":"col","st":{"gap":4},"c":[{"t":"div","st":{"h":20}},{"t":"div","st":{"h":30}}]})") == 54);   // two plugins
    CHECK(with(R"({"t":"text","s":"x"})") == 0);                          // no height that is known
    CHECK(with(R"({"t":"div","st":{"h":-500}})") == 0);
    ui_inject_set("accountpanel-above", R"({"t":"div","st":{"h":5000}})");
    CHECK(rail_height(&view, &window, &app) == 0);                        // higher than the window
    for (const char* odd : {R"({"t":"div","st":{"h":1e39}})", R"({"t":"div","st":{"h":1e30,"m":[1e30,0,0,0]}})"}) {
        ui_inject_set("accountpanel-above", odd);
        CHECK(panel_space(58) == 77 + 4000 && rail_height(&view, &window, &app) == 0);
    }
    CHECK(with(R"({"t":"div","st":{"h":1e39,"m":[-1e39,0,0,0]}})") == 0);   // (no number)
    CHECK(with(R"({"t":"div","st":{"h":100}})") == 100);
    g_no_panel = true;                                                    // the server list has the whole height there
    CHECK(rail_height(&view, &window, &app) == 1200 && g_asked_view == &view && g_asked_app == &app);
    g_no_panel = false;
    CHECK(more() == 100);
    ui_inject_set("chatbar-buttons", R"({"t":"div","st":{"h":7}})");      // another slot
    CHECK(more() == 100);
    ui_inject_set("chatbar-buttons", "");
    g_failed = true;                                                      // plugin elements are off
    CHECK(more() == 0);
    g_failed = false;
    g_ready_stub = false;                                                 // and so are Cinder's own
    CHECK(more() == 0);
    g_ready_stub = true;
    CHECK(more() == 100);
    CHECK(with("") == 0);
    g_logs.clear();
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

int main() {
    using Order = std::vector<std::string>;
    install_checks();
    space_checks();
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

    printf("accountpanel_native_test: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
#endif
