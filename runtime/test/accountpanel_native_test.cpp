// The account panel's right-click layer without Phoenix: the panel's card call (user_panels_child,
// ui/ui_inject.cpp), the layer's listener (ui/click_actions.cpp) and the click id JS gets, run
// together. Phoenix's elements, its hover test and the symbols are stubbed below.
// Built twice, as both files keep their state in unnamed namespaces: with ACCOUNTPANEL_CLICKS it is
// click_actions.cpp and its stubs, without it ui_inject.cpp and the checks.
// Then the two places made of nodes (canary 2.0.102318: this panel's cards and the member list).
// At the end the chat bar's buttons, from the same file: what counts as working without the gift button's hook.
//   sh test/accountpanel_native_test.sh   (from runtime/; Linux)
#include <algorithm>
#include <array>
#include <cstdint>
#include <set>
#include <string>
#include <vector>

struct Pushed { void* data; const void* const* vtable; size_t list; };
extern std::vector<Pushed> g_pushed;
extern bool t_hovered;
extern uint8_t g_inter[0x400];   // the layer's Interactivity
void test_clicks_on(bool on);
void test_row(std::array<float, 4> box, float x, float y, bool hovered);   // a message row hears the press
void test_row_reset();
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
    g_on = on;
    g_fn[S_HOVERED] = (uint8_t*)&hovered_stub;
    g_mouse_move_list = kMouseDownList + 0x20;
}
void test_row_reset() { g_areas = {}; }
void test_row(std::array<float, 4> box, float x, float y, bool hovered) {
    alignas(8) uint8_t ev[0x20] = {}, hitbox[0x40] = {}, window[0x8000] = {}, app[0x1000] = {};
    const float at[2] = {x, y};
    memcpy(ev, at, 8);
    ev[kEvButton] = kButtonLeft;
    memcpy(hitbox + 8, box.data(), 16);
    t_hovered = hovered && x >= box[0] && x < box[0] + box[2] && y >= box[1] && y < box[1] + box[3];
    row_press((void*)1, ev, kPhaseCapture, hitbox, window, app);
    t_hovered = true;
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
static std::map<std::string, uint8_t*> g_syms;
uint8_t* cinder_symbol_opt(const char* name) {
    if (auto it = g_syms.find(name); it != g_syms.end()) return it->second;
    return g_builders.count(name) ? (uint8_t*)&button_stub : nullptr;
}
int64_t cinder_field(const char*, int64_t v) { return v; }
static const char* g_build = "2.0.102344";
const char* cinder_build() { return g_build; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
uint8_t* cinder_exe_base() { return nullptr; }
bool cinder_plugin_enabled(const char*, bool d) { return d; }
void cinder_message_drawn(uint64_t) {}
bool cinder_setting_bool(const char*, const char*, bool d) { return d; }
unsigned cinder_settings_generation() { return 1; }
static uint8_t g_thunk[64];
static bool g_writes = false;
void* cinder_near_slot(void*) { return g_writes ? g_thunk : nullptr; }
short cinder_key_state(int) { return 0; }   // no key is held
bool cinder_write_code(uint8_t* p, const uint8_t* src, size_t n) { if (g_writes) memcpy(p, src, n); return g_writes; }
// ui/node_slots.cpp: a node is a number here, and one with an element added is 100 more.
static bool g_nodes_ready = true, g_node_add = true;
bool node_slots_ready(const char*) { return g_nodes_ready; }
std::shared_ptr<const nlohmann::json> node_slot_for(const NodeSlot& slot, uint64_t id) { CHECK(id == 0); return ui_inject_slot(slot.prefix); }
uint64_t node_slot_version(const std::shared_ptr<const nlohmann::json>& node) { return node->size(); }
void node_slot_fail(NodeSlot& slot, const char*) { slot.off = true; g_order.push_back("off"); }
uint64_t node_slot_add(uint64_t parent, NodeSlot& slot, uint64_t id, uint64_t version) {
    CHECK(id == 0 && version == 1);
    g_order.push_back(slot.prefix);
    return g_node_add ? parent + 100 : 0;
}
void modal_capture(void*, void*) {}
static bool g_modal = false;
bool modal_any_open() { return g_modal; }
bool modal_redraw_pane() { return false; }
bool modal_redraw_rail() { return false; }
void modal_redraw_front() {}
void modal_redraw_front_from_event() {}
void modal_redraw_note_pane(void*) {}
bool message_top_install(uint8_t*) { return true; }
bool native_page_ready() { return g_ready_stub; }
bool native_page_press(uint64_t, int) { return false; }
void native_tree_report_typing() {}
bool native_page_hover(uint64_t, bool) { return false; }
void native_page_request_redraw() {}
void native_page_request_page_redraw() {}
bool native_div_background(uint8_t*, uint32_t) { return false; }
bool grey_images_install() { return false; }   // no picture is drawn here
bool grey_images_ready() { return false; }
bool grey_images_wrap(void*, uint64_t, GreyImages, std::vector<GreyAttachment>) { return false; }
bool grey_images_mouse(uint64_t, float, float, bool) { return false; }
bool native_page_wrap(void*, void (*decorate)(uint8_t*, void*), void* ctx) {
    alignas(16) uint8_t div[0x10] = {};
    *(uint8_t**)(div + 8) = g_inter;
    decorate(div, ctx);
    return true;
}
int native_page_wrap_marker(void*, float size, void (*decorate)(uint8_t*, void*), void* ctx, float inset) {
    CHECK(inset == -size / 2);   // as far to each side
    return native_page_wrap(nullptr, decorate, ctx);
}
bool native_page_wrap_bottom(void*, float, void (*)(uint8_t*, void*), void*) { CHECK(!"the panel must not be wrapped"); return false; }
size_t native_div_bytes() { return 0x88; }
bool native_div_wrap_column(void*) { return false; }
void* native_alloc(size_t, size_t) { return nullptr; }
bool native_tree_wrap(void* any, const nlohmann::json& node, bool after, void (*click)(uint8_t* div, uint64_t id),
                      bool horizontal) { g_order.push_back(node.value("mine", "slot")); return true; }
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

// A thread open beside its channel: both panes go through the gift button's hook each time the window is drawn.
static std::vector<std::pair<uint64_t, bool>> g_told;
static void* no_button_stub(void* out, void*, void*, void*, uint64_t) { *(void**)out = nullptr; return out; }
static void two_panes() {
    static uint8_t type[16], panes[2][0x2000];
    const uint64_t ids[] = {1400000000000000001ull, 1400000000000000002ull};
    memset(type, 0xab, sizeof type);
    for (int i = 0; i < 2; i++) {
        panes[i][0] = 1;
        memcpy(panes[i] + 8, &ids[i], 8);
        memcpy(panes[i] + g_pane_composer + kHandleTypeId, type, 16);
    }
    g_composer_type = type;
    g_entity_read = nullptr;
    g_pane_layout_bad = false;
    g_panes = {};
    g_chat_orig[0] = (ChatFn)&button_stub;
    alignas(16) uint8_t out[0x40];
    const auto draw = [&](int i) { ((ChatFn)chat_hook_for(0))(out, panes[i], nullptr, nullptr, 0); };
    ui_inject_set_channel_listener([](uint64_t id, bool pointed) { g_told.push_back({id, pointed}); });
    g_told.clear();
    using Told = std::vector<std::pair<uint64_t, bool>>;
    for (int n = 0; n < 500; n++) { draw(0); draw(1); }
    CHECK((g_told == Told{{ids[0], false}, {ids[1], false}}));   // each as it opens, and nothing in 1000 draws
    const int channel = g_panes.find(ids[0]), thread = g_panes.find(ids[1]);
    CHECK(channel >= 0 && thread >= 0 && channel != thread);
    // The listeners that the bars really have: each bar's button with the same id 7, built in either order.
    struct Bar { Pushed press, hover; } bars[2];
    const auto build = [&](int i) {
        g_pushed.clear();
        const InChatPane in(g_panes.find(ids[i]), g_panes.panes[g_panes.find(ids[i])].opened);
        add_press(out, 7);
        ui_inject_add_hover(out, 7);
        bars[i] = {g_pushed.at(0), g_pushed.at(1)};
    };
    const auto fire = [](const Pushed& p) { g_pushed = {p}; press(3); };   // (a right click: button 2 in JavaScript)
    const auto move = [](const Pushed& p, bool over) {
        alignas(8) uint8_t ev[0x20] = {}, app[0x1000] = {};
        t_hovered = over;
        using call_t = void(__fastcall*)(void*, uint8_t*, uint8_t, void*, void*, void*);
        ((call_t)p.vtable[3])(p.data, ev, 0, nullptr, nullptr, app);
        t_hovered = true;
    };
    for (const auto order : {std::array<int, 2>{0, 1}, std::array<int, 2>{1, 0}}) {
        build(order[0]);
        build(order[1]);
        for (int i : {0, 1}) {
            click_actions_hover_end();
            g_told.clear();
            move(bars[i].hover, true);
            move(bars[1 - i].hover, false);
            CHECK((g_told == Told{{ids[i], true}}) && g_clicks.back() == (std::pair<uint64_t, int>{7, 4}));
            g_told.clear();
            fire(bars[i].press);
            CHECK((g_told == Told{{ids[i], false}}));
            CHECK((g_clicks == std::vector<std::pair<uint64_t, int>>{{7, 2}}));
            CHECK(g_pane_channel.load() == ids[i]);
        }
    }
    // The other layers' handler is the same one, whichever was built last.
    g_pushed.clear();
    ui_inject_set("account-panel:context", "{}");
    frame();
    g_told.clear();
    fire(bars[0].press);
    CHECK((g_told == Told{{ids[0], false}}) && g_clicks.size() == 1 && g_clicks[0].first == 7);
    ui_inject_set("account-panel:context", "");
    // The pane shows another channel, or another pane took its place, and the old button is clicked: nothing.
    const uint64_t later = ids[1] + 5;
    memcpy(panes[1] + 8, &later, 8);
    draw(1);
    g_told.clear();
    fire(bars[1].press);
    move(bars[1].hover, true);
    CHECK(g_told.empty() && g_clicks.empty());
    memcpy(panes[1] + 8, &ids[1], 8);
    draw(1);
    build(0);
    g_told.clear();
    fire(bars[0].press);
    CHECK((g_told == Told{{ids[0], false}}));
    fire(bars[0].press);
    CHECK(g_told.size() == 1 && g_clicks.size() == 1);   // clicked again: the click, and no news
    ui_inject_channel_again();
    draw(1);
    draw(0);
    CHECK(g_told.size() == 2 && g_told.back() == (std::pair<uint64_t, bool>{ids[0], false}));   // asked again: the one in use
    // A pass that gives no element, and one that does: a button built elsewhere afterwards is no pane's.
    for (const ChatFn stub : {(ChatFn)&no_button_stub, (ChatFn)&button_stub}) {
        g_chat_orig[0] = stub;
        draw(1);
        CHECK(t_chat_pane == -1);
        g_told.clear();
        g_pushed.clear();
        ui_inject_add_hover(out, 7);
        add_press(out, 7);
        press(0);
        CHECK(g_told.empty());
    }
    // A press into either chat, with the listeners its bar has: the channel is 375 to 775 wide, the thread 801 to 1265, and
    // the boxes' buttons are at y 667. button: 2 left, 3 right.
    struct Box { float b[4]; } bar[2] = {{{500, 667, 190, 32}}, {{1030, 667, 190, 32}}}, head{{500, 89, 200, 32}};
    Pushed box[2], layer[2], header;
    const auto redraw = [&] {
        for (int i : {0, 1}) { g_pushed.clear(); draw(i); layer[i] = g_pushed.at(0); box[i] = g_pushed.at(1); }
        g_pushed.clear();
        click_actions_add_chat_press(out, 0, nullptr);
        header = g_pushed.at(0);
    };
    bool rows[2] = {true, true}, over = true;
    const auto click = [&](float x, float y, std::array<int, 2> order = {0, 1}) {
        alignas(8) uint8_t ev[0x20] = {}, app[0x1000] = {};
        const float at[2] = {x, y};
        memcpy(ev, at, 8);
        ev[0x08] = 1;
        ev[0x10] = 2;
        app[kTestPropagate] = 1;
        const auto send = [&](const Pushed& p, const Box& b, uint8_t phase) {
            alignas(8) uint8_t hitbox[0x40] = {};
            memcpy(hitbox + 8, b.b, 16);
            using call_t = void(__fastcall*)(void*, uint8_t*, uint8_t, void*, void*, void*);
            ((call_t)p.vtable[3])(p.data, ev, phase, hitbox, nullptr, app);
        };
        g_told.clear();
        for (uint8_t phase : {1, 0}) {
            if (phase) {
                send(header, head, phase);
                if (rows[0]) test_row({375, 300, 400, 60}, x, y, over);
                if (rows[1]) test_row({801, 300, 464, 60}, x, y, over);
            }
            for (int i : order) {
                t_hovered = over;
                send(layer[i], bar[i], phase);
                t_hovered = true;
                send(box[i], bar[i], phase);
            }
        }
        CHECK(app[kTestPropagate] == 1);   // Phoenix gets the press as well
    };
    redraw();
    for (const auto order : {std::array<int, 2>{0, 1}, std::array<int, 2>{1, 0}}) {
        click(460, 683, order);   // an empty box
        click(940, 683, order);
        CHECK((g_told == Told{{ids[1], false}}) && g_pane_channel.load() == ids[1]);
        click(460, 683, order);
        CHECK((g_told == Told{{ids[0], false}}) && g_pane_channel.load() == ids[0]);
        click(460, 683, order);
        CHECK(g_told.empty());   // again: no news
        click(900, 320, order);  // a message
        CHECK((g_told == Told{{ids[1], false}}));
        click(400, 105, order);  // the header
        CHECK((g_told == Told{{ids[0], false}}));
        for (const auto& at : {std::array<float, 2>{220, 715}, {140, 380}, {788, 683}, {1270, 400}, {900, 50}}) {
            click(at[0], at[1], order);   // your own panel, the channel list, between the two, beside them, above them
            CHECK(g_told.empty() && !ui_inject_chat_unsure());
        }
        over = false;   // a menu over a message, between two messages, over the box and over the header
        for (const auto& at : {std::array<float, 2>{900, 320}, {900, 500}, {940, 683}, {940, 105}}) {
            click(at[0], at[1], order);
            CHECK(g_told.empty() && !ui_inject_chat_unsure());
        }
        over = true;
        g_modal = true;
        click(940, 683, order);
        CHECK(g_told.empty());
        g_modal = false;
    }
    // Nothing feels the press, and no layer has been felt yet (it might be clipped): not certain.
    test_row_reset();
    over = false;
    click(940, 683);
    CHECK(g_told.empty() && ui_inject_chat_unsure());
    over = true;
    click(460, 683);
    CHECK(!ui_inject_chat_unsure());
    // The thread has no messages yet: nothing says how wide it is. Then it isn't certain, until somebody types or clicks.
    rows[1] = false;
    test_row_reset();
    click(940, 683);
    CHECK(g_told.empty() && ui_inject_chat_unsure());
    click(460, 683);
    CHECK(!ui_inject_chat_unsure());
    rows[1] = true;
    click(940, 683);
    CHECK((g_told == Told{{ids[1], false}}) && !ui_inject_chat_unsure());
    // Each bar has its own chat's slot, and the common one while it has none.
    const auto built = [&](int i) { g_order.clear(); draw(i); return g_order; };
    using Names = std::vector<std::string>;
    ui_inject_set("chatbar-buttons:" + std::to_string(ids[1]), R"({"mine": "thread"})");
    CHECK(built(0) == Names{"slot"} && built(1) == Names{"thread"});
    ui_inject_set("chatbar-buttons:" + std::to_string(ids[1]), "");
    CHECK(built(1) == Names{"slot"});
    // One chat: no listener at all.
    const ChatPanes two = g_panes;
    g_panes = {};
    g_pushed.clear();
    draw(0);
    click_actions_add_chat_press(out, 0, nullptr);
    CHECK(g_pushed.empty());
    g_panes = two;
    draw(1);
    draw(0);
    use_pane(g_panes.find(ids[0]), g_panes.panes[g_panes.find(ids[0])].opened, true);
    g_told.clear();
    // A text waits for its own pane, whichever is drawn first.
    CHECK(ui_inject_append_draft("x", std::to_string(ids[1])) && ui_inject_append_draft("y", "") && !ui_inject_append_draft("z", "15"));
    CHECK(g_pending.size() == 2 && g_pending[0].pane == panes[1] && g_pending[1].pane == panes[0]);
    draw(0);
    CHECK(g_pending.size() == 1 && g_pending[0].text == "x");
    draw(1);
    CHECK(g_pending.empty());
    ui_inject_set_channel_listener(nullptr);
    g_panes = {};
    g_pane_channel = 0;
    g_composer_type = nullptr;
    g_chat_orig[0] = nullptr;
    g_clicks.clear();
    g_logs.clear();
}

// The message box's text: where RichTextState keeps it is read from set_text's own code. The bytes are Discord's.
static uint8_t g_state[0x100];
static uint8_t* state_stub(const void*, void*) { return g_state; }
static void message_box() {
    // Entity::read: its start and its TypeId check (pcmpeqb xmm0, [rip+0x40]).
    static uint8_t read[0x100] = {0x56,0x57,0x48,0x83,0xec,0x48,0x48,0x8d,0x42,0x28,0x8b,0x11,0x44,0x8b,0x41,0x04};
    memcpy(read + 0x39, "\x66\x0f\x74\x05\x40\x00\x00\x00", 8);
    memset(read + 0x81, 0xab, 16);
    static uint8_t set_text[0x200], pane[0x2000];
    memcpy(pane + 0x1830 + kHandleTypeId, read + 0x81, 16);
    static const char typed[] = "hello";
    static void* app = nullptr;
    const auto code = [](uint8_t ptr, int at) {
        const uint8_t c[] = {0x4c,0x8b,0x47,(uint8_t)(ptr + 8),0x4c,0x39,0x45,0x10,0x75,0x15,0x48,0x8b,0x4d,0x08,0x48,0x8b,0x57,ptr,0xe8,1,2,3,4,0x85,0xc0};
        memcpy(set_text + at, c, sizeof c);
    };
    // Discord's text is at `at` in the state; what Cinder reads ("-": the message box is off).
    const auto reads = [&](const char* build, size_t at) -> std::string {
        g_build = build;
        memset(g_state, 0xff, sizeof g_state);
        const char* ptr = typed;
        const size_t len = sizeof typed - 1;
        memcpy(g_state + at + 8, &ptr, 8);
        memcpy(g_state + at + 16, &len, 8);
        g_syms = {{"entity_read_rich_text", read}, {"rich_text_set_text", set_text}};
        g_composer_type = nullptr;
        g_draft.clear();
        ui_inject_install(nullptr);
        CHECK(g_composer_type == read + 0x81);        // the open channel is read either way
        if (!g_entity_read) return "-";
        g_entity_read = &state_stub;
        read_draft(pane, (uint64_t)&app);
        return g_entity_read ? ui_inject_draft() : "-";
    };
    memset(set_text, 0x90, sizeof set_text);
    code(0x58, 165);
    CHECK(reads("2.0.102344", 0x50) == "hello");
    CHECK(reads("2.0.102344", 0x20) == "-");          // not there after all: off, and said so
    CHECK(cinder_features::states()["composer.text"].state == "missing");
    code(0x58, 300);
    CHECK(reads("2.0.102344", 0x50) == "-");          // twice: not taken
    memset(set_text, 0x90, sizeof set_text);
    code(0x38, 162);
    CHECK(reads("2.0.102170", 0x30) == "hello");
    memset(set_text, 0x90, sizeof set_text);          // other code: only on the releases that were checked
    CHECK(reads("2.0.101652", 0x30) == "hello");
    CHECK(reads("2.0.102999", 0x30) == "-" && reads("", 0x30) == "-");
    g_syms.clear();
    g_entity_read = nullptr;
    g_composer_type = nullptr;
    g_logs.clear();
}

// child(node, child) -> node: what it got, and the node moved on.
static uint64_t g_node_parent = 0;
static uint64_t __fastcall node_child_stub(uint64_t node, void* child) {
    CHECK(child == g_card);
    g_node_parent = node;
    g_order.push_back("child");
    return node + 1;
}
static void node_places() {
    using Order = std::vector<std::string>;
    struct Place { const char* name; const char* slot; NodeSlot& state; bool (*install)(uint8_t*); };
    const Place places[] = {{"user_panels_child_node", "accountpanel-above", g_cards_slot, &user_panels_install},
                            {"member_list_child_node", "memberlist-above", g_list_slot, &member_list_install}};
    for (const Place& p : places) {
        // The call in Phoenix, and a child function near enough for it: a jump to the stub.
        static uint8_t code[64];
        uint8_t* child = code + 32;
        const auto reset = [&](int32_t rel) { memset(code, 0x90, sizeof code); code[0] = 0xe8; memcpy(code + 1, &rel, 4); };
        const std::string call = std::string(p.name) + "_call";
        const int32_t right = 32 - 5;
        g_syms.clear();
        g_writes = true;
        reset(right);
        CHECK(!p.install(nullptr) && code[1] == right);                       // not in the map
        g_syms = {{call, code}};
        CHECK(!p.install(nullptr) && code[1] == right);                       // only one of the two
        g_syms = {{call, code}, {p.name, child}};
        reset(right + 1);
        CHECK(!p.install(nullptr) && code[1] == right + 1);                   // it calls something else
        reset(right);
        code[0] = 0xe9;
        CHECK(!p.install(nullptr) && code[1] == right);                       // no call
        reset(right);
        g_nodes_ready = false;
        CHECK(!p.install(nullptr) && code[1] == right);                       // the node functions are missing
        g_nodes_ready = true;
        CHECK(p.install(nullptr));
        int32_t rel;
        memcpy(&rel, code + 1, 4);
        CHECK(code[0] == 0xe8 && (uintptr_t)code + 5 + rel == (uintptr_t)g_thunk);
        CHECK(g_thunk[0] == 0x48 && g_thunk[1] == 0xb8 && g_thunk[10] == 0xff && g_thunk[11] == 0xe0);
        NodeChildFn hook;
        memcpy(&hook, g_thunk + 2, 8);
        NodeChildFn& original = &p == places ? g_cards_node : g_list_node;
        CHECK((uint8_t*)original == child);
        original = &node_child_stub;

        const auto add = [&](uint64_t node, const Order& order, uint64_t parent) {
            g_order.clear();
            CHECK(hook(node, g_card) == parent + 1 && g_node_parent == parent && g_order == order);
        };
        add(7, {"child"}, 7);                                                 // an empty slot: Phoenix's child alone
        ui_inject_set(p.slot, "{\"t\":\"x\"}");
        add(7, {p.slot, "child"}, 107);                                       // first ours, then Phoenix's, in the node given back
        add(0, {"child"}, 0);
        g_ready_stub = false;
        add(7, {"child"}, 7);
        g_ready_stub = true;
        g_node_add = false;
        add(7, {p.slot, "off", "child"}, 7);                                  // it failed: the node Phoenix gave, and off from then on
        g_node_add = true;
        add(7, {"child"}, 7);
        p.state.off = false;
        ui_inject_set(p.slot, "");
        add(7, {"child"}, 7);
    }
    g_syms.clear();
    g_writes = false;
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

    node_places();
    chat_bar();
    two_panes();
    message_box();

    printf("accountpanel_native_test: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
#endif
