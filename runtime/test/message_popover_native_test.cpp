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
static std::vector<u64> g_told;
void cinder_message_popover_shown(uint64_t id) { g_told.push_back(id); }
bool native_page_ready() { return true; }
void native_page_request_redraw() {}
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

    // Four are kept, as in MessagePopover.js: the fifth message takes the first one's place.
    g_told.clear();
    for (u64 i = 1; i <= 3; i++) bar(a + i);
    bar(b);
    CHECK(g_told.size() == 3);
    bar(a);
    CHECK(g_told.size() == 4 && g_told.back() == a);
    g_told.clear();
    message_popover_want(true);   // JS forgot them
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
