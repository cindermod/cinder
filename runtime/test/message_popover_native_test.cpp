// The plugins' buttons in the bar over a message (ui/message_popover.cpp, ui/node_slots.cpp) without Phoenix: every frame
// has the buttons or their place, also with two bars in one frame, and each message is asked for once.
//   sh test/message_popover_native_test.sh   (from runtime/; Linux)
#include "ui/node_slots.cpp"
#include "ui/message_popover.cpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)
#include <cstdarg>
#include <map>
#include <vector>

static int g_bad = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_bad++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

void vp_log(const char*, ...) {}
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}

static std::map<std::string, std::shared_ptr<const nlohmann::json>> g_slots;
static void set(const std::string& name, const char* json) { g_slots[name] = std::make_shared<const nlohmann::json>(nlohmann::json::parse(json)); }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { auto it = g_slots.find(name); return it == g_slots.end() ? nullptr : it->second; }
void ui_inject_add_press(uint8_t*, uint64_t) {}
static std::vector<u64> g_told, g_gone;
void cinder_message_popover_shown(uint64_t id, bool shown) { (shown ? g_told : g_gone).push_back(id); }
static int g_redraws = 0;
void modal_refresh_bar() { g_redraws++; }
bool native_page_ready() { return true; }
void* native_alloc(size_t, size_t n) { return malloc(n); }
static std::string g_built;   // what the element's closure drew last
bool native_tree_build(const nlohmann::json& node, void*, void (*)(uint8_t*, uint64_t)) { g_built = node.dump(); return true; }
bool native_empty_element(void*) { g_built = "empty"; return true; }

static std::vector<std::string> g_frame;   // what the plugins' part of each bar of this frame drew
static u64 __fastcall new_node() { return 7; }
static void* __fastcall keyed(void* out, void* key, void* rc, const void* vtable, void* placeholder) {
    auto* k = (u64*)key;
    free((void*)k[1]);
    free((void*)((u64*)placeholder)[1]);
    using Call = void* (__fastcall*)(void*, const void*, void*, void*);
    alignas(16) uint8_t any[64];
    ((Call)((const void* const*)vtable)[5])(any, (const uint8_t*)rc + 16, nullptr, nullptr);
    free(rc);
    return out;
}
static u64 __fastcall add_cached(u64 node, void*) { g_frame.push_back(g_built); return node + 100; }
static u64 __fastcall phoenix(u64 bar, u64, u64, u64) { return bar + 1; }

extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID, LPVOID* orig) { *orig = target; return MH_OK; }
extern "C" MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
int64_t cinder_field(const char*, int64_t) { return 8; }
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    return n == "hover_bar_quick" ? (uint8_t*)&phoenix : n == "ui_node_new_node" ? (uint8_t*)&new_node
         : n == "ui_node_add_cached" ? (uint8_t*)&add_cached : n == "ui_node_keyed_element" ? (uint8_t*)&keyed : nullptr;
}

static u64 bar(const u64& id) {
    struct { u64 x; const u64* id; } env{0, &id};
    return quick_hook(1, (u64)&env, 0, 0);
}

int main() {
    const u64 a = 1320000000000814477ull, b = 1320000000000203305ull;
    CHECK(message_popover_install());
    CHECK(bar(a) == 2 && g_frame.empty() && g_told.empty());   // no plugin has a button
    message_popover_want(true);
    set("message-popover-place", R"({"place":1})");

    // JS answers late, and for one message before the other. No frame is without the place.
    const std::string place = R"({"place":1})", buttons_a = R"({"buttons":"a"})", buttons_b = R"({"buttons":"b"})";
    for (int frame = 0; frame < 24; frame++) {
        if (frame == 5) set("message-popover:" + std::to_string(a), buttons_a.c_str());
        if (frame == 9) set("message-popover:" + std::to_string(b), buttons_b.c_str());
        if (frame == 15) set("message-popover:" + std::to_string(a), "null");   // taken out by JS
        g_frame.clear();
        CHECK(bar(a) == 102 && bar(b) == 102);
        CHECK(g_frame == (std::vector<std::string>{frame < 5 || frame >= 15 ? place : buttons_a, frame < 9 ? place : buttons_b}));
    }
    CHECK(g_told == (std::vector<u64>{a, b}));   // once each, not in every frame

    // Phoenix draws the bar of every message the mouse has been on, in each frame. JS answers each name with a slot, which
    // asks for a frame: six messages are named once, and then no frame follows from another.
    g_told.clear();
    size_t quiet = 0;
    for (int frame = 0; frame < 300; frame++) {
        const size_t told = g_told.size();
        for (u64 i = 1; i <= 6; i++) bar(a + i);
        for (size_t n = told; n < g_told.size(); n++) set("message-popover:" + std::to_string(g_told[n]), buttons_a.c_str());
        quiet = g_told.size() == told ? quiet + 1 : 0;
    }
    CHECK(g_told.size() == 6 && quiet == 299);
    CHECK(g_gone.empty());   // the two from before are only taken out when another comes

    // The bars of a channel that was left are gone with the next new one, those still drawn stay.
    bar(a + 7);
    CHECK(g_gone == (std::vector<u64>{b, a}) || g_gone == (std::vector<u64>{a, b}));
    g_told.clear();
    for (int frame = 0; frame < 20; frame++) for (u64 i = 1; i <= 7; i++) bar(a + i);
    CHECK(g_told.empty());
    bar(a);
    CHECK(g_told == std::vector<u64>{a});   // drawn again: named again

    // More than can be kept: some have only the place, and nothing is named in turn.
    g_told.clear();
    for (int frame = 0; frame < 100; frame++) for (u64 i = 0; i < 300; i++) bar(a + 100 + i);
    const size_t named = g_told.size();
    CHECK(named > 0 && named <= 300);
    for (int frame = 0; frame < 100; frame++) for (u64 i = 0; i < 300; i++) bar(a + 100 + i);
    CHECK(g_told.size() == named);

    g_told.clear();
    g_redraws = 0;
    message_popover_want(true);   // a plugin has one again: JS knows none
    CHECK(g_redraws == 1);
    bar(a);
    bar(a);
    CHECK(g_told == std::vector<u64>{a});

    // Without a button in any plugin nothing is kept free.
    message_popover_want(false);
    g_frame.clear();
    CHECK(bar(a) == 2 && g_frame.empty());
    printf("%d checks, %d failed\n", g_checks, g_bad);
    return g_bad != 0;
}
