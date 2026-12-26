// The message box's text on Linux (ui/ui_inject.cpp) without Phoenix: read behind both type checks while
// the chat bar is built, and what plugins add or replace written once, to the box as it is then. A box
// that isn't where the symbol map says is left alone. Phoenix's entities and functions are stubbed below.
//   sh test/messagebox_native_test.sh   (from runtime/; Linux)
#include "ui/ui_inject.cpp"
#include "test/hook_at_once.h"
#include <cstdarg>
#include <cstdio>

static int g_bad = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_bad++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static std::vector<std::string> g_logs;
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
static bool logged(const char* what) {
    for (auto& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}

// ---- Phoenix's side: an App with its entity map at +0x28, a RichTextState, a ChatPaneView

constexpr size_t kComposer = 0x1a90, kMap = 0x28;
alignas(16) static const uint8_t kType[16] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
alignas(16) static const uint8_t kOther[16] = {9, 9, 9};
static uint8_t g_app[0x1000], g_pane[0x3000];
struct State { uint8_t before[0x30]; size_t cap; const char* ptr; size_t len; } g_state;
static_assert(offsetof(State, ptr) == 0x38 && offsetof(State, len) == 0x40);
struct Handle { uint32_t index, generation; void* weak; uint8_t type[16]; };
static_assert(sizeof(Handle) == 0x20);
static Handle& box() { return *(Handle*)(g_pane + kComposer); }
static struct { void* app; uint32_t entity, generation; } g_cx;

static std::string g_text;   // what the box holds
static bool g_there = true, g_leased = false, g_run_closure = true;
static int g_gets = 0, g_sets = 0, g_updates = 0, g_live = 0;
static void box_is(const std::string& t) { g_text = t; g_state.ptr = g_text.data(); g_state.len = g_text.size(); }

static const uint8_t* g_answers = kType;
static void type_id(uint8_t* out, const void* self) { CHECK(self == &g_state); memcpy(out, g_answers, 16); }
static void* const kStateVtable[4] = {nullptr, (void*)0x200, (void*)8, (void*)&type_id};
static AnyEntity entity_map_get(void* map, uint32_t index, uint32_t generation) {
    g_gets++;
    CHECK(map == g_app + kMap && !g_leased);
    if (!g_there || index != 7 || generation != 3) return {nullptr, nullptr};
    return {(uint8_t*)&g_state, kStateVtable};
}
static void update_entity(void* app, const void* handle, const char* type, size_t len, void* env, const void* vtable) {
    g_updates++;
    CHECK(app == g_app && handle == &box());
    CHECK(std::string(type, len) == "mana_gpui::components::rich_text::state::RichTextState" && len == 0x36);
    auto* vt = (void* const*)vtable;
    CHECK(!vt[0] && (size_t)vt[1] == 0x18 && (size_t)vt[2] == 8);
    if (!g_run_closure) return;
    g_leased = true;   // out of the map while its closure runs
    ((void (*)(void*, void*, const void*, void*))vt[4])(env, &g_state, kStateVtable, app);
    g_leased = false;
}
static void* handle_clone(void* out, const void* src) { CHECK(src == &box()); memcpy(out, src, 0x20); g_live++; return out; }
static void weak_drop(void* field) { CHECK(*(void**)field == box().weak); g_live--; }
static void set_text(void* state, const char* ptr, size_t len, void* ctx) {
    g_sets++;
    CHECK(state == &g_state && ptr && g_live == 1);
    CHECK(*(void**)ctx == g_app && !memcmp((uint8_t*)ctx + 8, &box(), 0x20));
    box_is(std::string(ptr, len));
}

static void* gift_button(void* sret, void*, void*, void*, uint64_t) { *(void**)sret = nullptr; return sret; }   // hidden
// Phoenix builds the chat bar.
static void frame() {
    void* out[4] = {};
    chat_hook<0>(out, g_pane, nullptr, nullptr, (uint64_t)&g_cx);
}

static std::map<std::string, void*> g_symbols;
static int64_t g_composer_field = kComposer;
static void install() {
    g_logs.clear();
    memset(g_pane, 0, sizeof g_pane);
    g_pane[0] = 1;
    *(uint64_t*)(g_pane + 8) = 100000000000000001ull;
    box() = {7, 3, &g_state, {}};
    memcpy(box().type, kType, 16);
    g_there = g_run_closure = true;
    g_answers = kType;
    ui_inject_install(g_app);
}

static ULONGLONG g_now = 1000;
static int g_pane_redraws = 0, g_window_redraws = 0;
static bool g_pane_known = true;
ULONGLONG WINAPI GetTickCount64() { return g_now; }
bool modal_redraw_pane() { g_pane_redraws += g_pane_known; return g_pane_known; }
bool modal_redraw_rail() { return false; }
void native_page_request_redraw() { g_window_redraws++; }

uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : (uint8_t*)it->second; }
int64_t cinder_field(const char* name, int64_t v) { return !strcmp(name, "pane_composer") ? g_composer_field : v; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID, LPVOID* orig) { *orig = target; return MH_OK; }
extern "C" MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

// ---- the rest of Cinder, not used here

CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
uint8_t* cinder_exe_base() { return g_app; }
bool cinder_plugin_enabled(const char*, bool d) { return d; }
bool cinder_setting_bool(const char*, const char*, bool d) { return d; }
unsigned cinder_settings_generation() { return 1; }
void* cinder_near_slot(void*) { return nullptr; }
short cinder_key_state(int) { return 0; }
bool cinder_write_code(uint8_t*, const uint8_t*, size_t) { return false; }
void modal_capture(void*, void*) {}
void modal_redraw_front() {}
void modal_redraw_front_from_event() {}
void modal_redraw_note_pane(void*) {}
bool message_top_install(uint8_t*) { return true; }
bool native_page_ready() { return false; }
bool native_page_press(uint64_t, int) { return false; }
bool native_page_hover(uint64_t, bool) { return false; }
void native_page_request_page_redraw() {}
bool native_page_wrap(void*, void (*)(uint8_t*, void*), void*) { return false; }
bool native_page_wrap_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
size_t native_div_bytes() { return 0x88; }
bool native_div_wrap_column(void*) { return false; }
void* native_alloc(size_t, size_t) { return nullptr; }
bool native_tree_wrap(void*, const nlohmann::json&, bool, void (*)(uint8_t*, uint64_t), bool) { return false; }
bool native_tree_build(const nlohmann::json&, void*, void (*)(uint8_t*, uint64_t)) { return false; }
bool native_div_append(void*, void*) { return false; }
bool native_div_overlay_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
bool tooltip_host(void*) { return false; }
void tooltip_host_skipped() {}
bool click_actions_add_press(uint8_t*, uint64_t, void (*)(uint64_t, int, uint64_t)) { return false; }
bool click_actions_wrap_context(void*, float, uint64_t, void (*)(uint64_t, int, uint64_t)) { return false; }
bool click_actions_overlay_context(void*, float, uint64_t, void (*)(uint64_t, int, uint64_t)) { return false; }
bool click_actions_add_hover(uint8_t*, uint64_t, void (*)(uint64_t, bool)) { return false; }
void click_actions_hover_end() {}
void click_actions_note_chat_bar(const uint8_t*, uint64_t) {}

static std::vector<bool> g_empty;
static const char* const kNeeded[] = {"rich_text_type_id", "ui_entity_map_get", "ui_update_entity", "rich_text_set_text", "entity_handle_clone", "entity_weak_drop"};

int main() {
    const std::map<std::string, void*> all{
        {"ui_site_chatbar_gift", (void*)&gift_button}, {"rich_text_type_id", (void*)kType}, {"ui_entity_map_get", (void*)&entity_map_get},
        {"ui_update_entity", (void*)&update_entity}, {"rich_text_set_text", (void*)&set_text}, {"entity_handle_clone", (void*)&handle_clone},
        {"entity_weak_drop", (void*)&weak_drop}};
    g_cx = {g_app, 5, 1};
    ui_inject_set_draft_listener([](bool empty) { g_empty.push_back(empty); });
    std::string live;

    // Without the hook on the gift button nobody has the pane at hand while the chat bar is built
    g_symbols = all;
    g_symbols.erase("ui_site_chatbar_gift");
    install();
    CHECK(!ui_inject_can_write_draft() && !logged("the message box: ready") && logged("chat bar gift button not found"));

    // A map without one of them: nothing is written, and the two for reading are needed for that too
    box_is("typed");
    for (const char* gone : kNeeded) {
        g_symbols = all;
        g_symbols.erase(gone);
        install();
        CHECK(!ui_inject_can_write_draft() && !logged("the message box: ready"));
        bool reads = strcmp(gone, "rich_text_type_id") && strcmp(gone, "ui_entity_map_get");
        CHECK(ui_inject_box_text(&box(), g_app, &live) == reads);
        ui_inject_append_draft(" more");
        frame();
        CHECK(g_updates == 0 && g_text == "typed" && ui_inject_draft() == (reads ? "typed" : ""));
        box_is("");
        frame();
        box_is("typed");
    }
    g_symbols = all;
    g_composer_field = -1;   // where the box is in the pane isn't known
    install();
    g_gets = 0;
    CHECK(!ui_inject_can_write_draft() && logged("DraftStore off"));
    frame();
    CHECK(g_gets == 0 && ui_inject_draft().empty());
    g_composer_field = kComposer;

    // Read, as it is at each build of the chat bar; and right now, for Enter
    install();
    CHECK(ui_inject_can_write_draft() && logged("the message box: ready"));
    g_empty.clear();
    for (const char* t : {"", "h", "hi \xF0\x9F\x98\x80", " \n"}) {
        box_is(t);
        frame();
        CHECK(ui_inject_draft() == t);
    }
    CHECK((g_empty == std::vector<bool>{false, true}));
    box_is("newer");
    CHECK(ui_inject_draft() == " \n" && ui_inject_box_text(&box(), g_app, &live) && live == "newer");
    CHECK(g_sets == 0 && g_updates == 0);

    // Added at the end, in order, in one go, with the chat pane asked to draw
    ui_inject_append_draft(" one");
    ui_inject_append_draft(" two");
    CHECK(g_pane_redraws >= 2 && g_text == "newer");
    frame();
    CHECK(g_text == "newer one two" && g_sets == 1 && g_live == 0 && ui_inject_draft() == g_text);
    frame();
    CHECK(g_sets == 1);
    box_is("");   // (an empty text is a dangling pointer in Rust)
    ui_inject_append_draft("first");
    frame();
    CHECK(g_text == "first" && g_sets == 2);
    g_pane_known = false;   // no pane seen yet: the whole window
    ui_inject_append_draft("!");
    CHECK(g_window_redraws == 1);
    g_pane_known = true;
    // Nobody built the chat bar for more than two seconds: it isn't for the box open then
    g_now += 2001;
    frame();
    CHECK(g_text == "first" && g_sets == 2);
    frame();
    CHECK(g_sets == 2);

    // Replaced only while it still holds what the plugin saw
    ui_inject_replace_draft("first", "second");
    frame();
    CHECK(g_text == "second" && g_sets == 3);
    ui_inject_replace_draft("second", "third");
    box_is("second, typed on");
    frame();
    CHECK(g_text == "second, typed on" && g_sets == 3 && logged("the message box changed before"));
    ui_inject_replace_draft("second, typed on", "");
    frame();
    CHECK(g_text.empty() && g_sets == 4);
    ui_inject_replace_draft("", "");
    frame();
    CHECK(g_sets == 4 && g_live == 0);

    // Phoenix doesn't run the closure: said once, and from then on plugins get the clipboard
    g_run_closure = false;
    box_is("kept");
    ui_inject_append_draft(" more");
    frame();
    CHECK(g_text == "kept" && logged("writing the message box failed") && !ui_inject_can_write_draft());
    CHECK(ui_inject_draft() == "kept");

    // The entity is gone, or something else lies there: nothing is read or written, and the text it
    // last had isn't given out for what is in the box now
    auto off = [&](const char* what) {
        int updates = g_updates;
        CHECK(!ui_inject_box_text(&box(), g_app, &live));
        ui_inject_append_draft(" more");
        g_empty.clear();
        frame();
        CHECK(g_updates == updates && g_text == "typed" && ui_inject_draft().empty() && !ui_inject_can_write_draft());
        CHECK(g_empty == std::vector<bool>{true} && logged("DraftStore off"));
        frame();
        if (g_bad) fprintf(stderr, "  (%s)\n", what);
    };
    auto typed = [&] {
        install();
        box_is("typed");
        frame();
        CHECK(ui_inject_draft() == "typed");
    };
    typed();
    g_there = false;
    off("no entity");
    typed();
    g_answers = kOther;
    off("an entity of another type");
    typed();
    memcpy(box().type, kOther, 16);
    g_gets = 0;
    off("another field at the box's place");
    CHECK(g_gets == 0);   // Phoenix isn't asked about a handle that isn't one
    typed();
    g_state.len = (size_t)1 << 40;
    off("no text");

    printf("messagebox_native: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
