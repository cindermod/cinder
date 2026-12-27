// Plugin elements above a message's text (ui/message_top.cpp) without Phoenix, as on Linux: what the builder
// of a message's text gets, which messages get an element, what the element is made of, and that everything
// that goes wrong leaves the message as Phoenix made it. Phoenix's node functions are stand-ins below.
//   sh test/messagetop_native_test.sh   (from runtime/; Linux)
#include "ui/message_top.cpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)
#include <cstdarg>
#include <cstdlib>
#include <map>
#include <vector>

static int g_bad = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_bad++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static constexpr u64 kMessage = 100000000000000001ull;
static constexpr size_t kIdAt = 0x1f8;

static std::vector<std::string> g_logs;
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}

static std::map<std::string, std::shared_ptr<const nlohmann::json>> g_slots;
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { auto it = g_slots.find(name); return it == g_slots.end() ? nullptr : it->second; }
static void set_slot(u64 id, const char* json) {
    std::string name = "message-top:" + std::to_string(id);
    if (json) g_slots[name] = std::make_shared<const nlohmann::json>(nlohmann::json::parse(json));
    else g_slots.erase(name);
}
void ui_inject_add_press(uint8_t*, uint64_t) {}
static bool g_wanted = true, g_ready = true, g_tree_ok = true, g_empty_ok = true;
static int g_top_set = -1, g_trees = 0, g_empties = 0;
static std::string g_edited;
bool ui_inject_message_top_wanted() { return g_wanted; }
void cinder_message_top_set(bool on) { g_top_set = on; }
MsgLogMenuState msglog_menu_state(const std::string& id) { MsgLogMenuState s{}; s.edited = id == g_edited; return s; }
bool native_page_ready() { return g_ready; }
bool native_tree_build(const nlohmann::json&, void*, void (*)(uint8_t*, uint64_t)) { g_trees++; return g_tree_ok; }
bool native_empty_element(void*) { g_empties++; return g_empty_ok; }
static std::vector<void*> g_mem;
void* native_alloc(size_t, size_t size) { void* p = malloc(size); g_mem.push_back(p); return p; }

// ---- Phoenix's side
static u64 g_got[4], g_new = 0x7000;
static int g_built = 0;
static u64 text_orig(u64 a1, u64 a2, u64 a3, u64 a4) {   // (&env, parent) -> parent
    g_built++;
    g_got[0] = a1; g_got[1] = a2; g_got[2] = a3; g_got[3] = a4;
    return a2;
}
static u64 new_node() { return g_new++; }
struct Element { std::string key; const RcEnv* rc; const void* const* vtable; u64 tag, node; };
static std::vector<Element> g_elements;   // what was added, with the node it went to
static std::vector<u64> g_parents;
static void* keyed(void* out, void* key, void* rc, const void* vtable, void* placeholder) {
    const u64* k = (const u64*)key;
    const u64* p = (const u64*)placeholder;
    CHECK(k[0] >= k[2]);
    g_elements.push_back({std::string((const char*)k[1], k[2]), (const RcEnv*)rc, (const void* const*)vtable, p[0], *(const u64*)p[1]});
    memset(out, 0x11, 0x168);
    return out;
}
static bool g_add_faults = false;
static u64 add_cached(u64 node, void* element) {
    CHECK(*(const uint8_t*)element == 0x11);
    if (g_add_faults) *(volatile int*)8 = 0;
    g_parents.push_back(node);
    return node;
}

static uint8_t g_text_fn[16], g_exe[16];
static std::string g_absent;
static int64_t g_id_field = kIdAt;
uint8_t* cinder_symbol_opt(const char* name) {
    std::string n = name;
    if (n == g_absent) return nullptr;
    if (n == "msg_text_build") return g_text_fn;
    if (n == "ui_node_new_node") return (uint8_t*)&new_node;
    if (n == "ui_node_add_cached") return (uint8_t*)&add_cached;
    return n == "ui_node_keyed_element" ? (uint8_t*)&keyed : nullptr;
}
int64_t cinder_field(const char* name, int64_t) { return !strcmp(name, "content_props_message_id") ? g_id_field : kNoField; }
static TextBuildFn g_hook = nullptr;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    CHECK(target == g_text_fn);
    g_hook = (TextBuildFn)detour;
    *orig = (void*)&text_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

// One message's text, as Phoenix builds it: the props are the env's first word.
static bool build(u64 id) {
    static u64 env[16], props[0x60];
    memset(env, 0x5a, sizeof env);
    memset(props, 0x5a, sizeof props);
    memcpy((uint8_t*)props + kIdAt, &id, 8);
    env[0] = (u64)props;
    env[1] = 1;   // (Windows' place for them)
    g_built = 0;
    const size_t before = g_elements.size();
    CHECK(g_hook((u64)env, 0x4242, 3, 4) == 0x4242);
    CHECK(g_built == 1 && g_got[0] == (u64)env && g_got[1] == 0x4242 && g_got[2] == 3 && g_got[3] == 4);
    return g_elements.size() == before + 1;
}
// Phoenix lays the last element out: its vtable's call(out, &env, window, cx).
static void draw() {
    const Element& e = g_elements.back();
    u64 out[4] = {};
    using call_t = void* (*)(void*, const void*, void*, void*);
    CHECK(((call_t)e.vtable[5])(out, &e.rc->env, nullptr, nullptr) == out);
}

void cinder_fault_handler_install();   // platform/linux/win32.cpp

int main() {
    cinder_fault_handler_install();
    // Without one of its parts it stays off.
    for (const char* n : {"msg_text_build", "ui_node_new_node", "ui_node_add_cached", "ui_node_keyed_element"}) {
        g_absent = n;
        CHECK(!message_top_install(g_exe) && !g_hook);
    }
    g_absent.clear();
    for (int64_t bad : {kNoField, (int64_t)-8, (int64_t)0x2000}) {
        g_id_field = bad;
        CHECK(!message_top_install(g_exe) && !g_hook);
    }
    g_id_field = kIdAt;
    g_ready = false;
    CHECK(!message_top_install(g_exe) && !g_hook);
    g_ready = true;
    CHECK(message_top_install(g_exe) && g_hook);

    g_wanted = false;   // no accessory for above messages
    CHECK(!build(kMessage));
    g_wanted = true;

    // The first: an empty element, which shows JS that it works here.
    CHECK(build(kMessage) && g_top_set == -1);
    CHECK(g_parents.back() == 0x4242 && g_elements.back().key == "cinder-message-top-100000000000000001-0");
    CHECK(g_elements.back().tag == 5 && g_elements.back().node == 0x7000);
    const RcEnv* rc = g_elements.back().rc;
    CHECK(rc->strong == 1 && rc->weak == 1 && rc->env.id == kMessage);
    CHECK((size_t)g_elements.back().vtable[1] == 8 && (size_t)g_elements.back().vtable[2] == 8);   // the env's size and alignment
    draw();
    CHECK(g_top_set == 1 && g_empties == 1 && g_trees == 0);

    // From then on only what has something to show.
    CHECK(!build(kMessage));
    set_slot(kMessage, R"({"t":"x"})");
    CHECK(build(kMessage) && !build(kMessage + 1));
    draw();
    CHECK(g_trees == 1 && g_empties == 1);
    const std::string key = g_elements.back().key;
    CHECK(build(kMessage) && g_elements.back().key == key);
    set_slot(kMessage, R"({"t":"y"})");   // changed: another key, so Phoenix draws it anew
    CHECK(build(kMessage) && g_elements.back().key != key);
    set_slot(kMessage, nullptr);
    draw();                               // gone before it is laid out: nothing
    CHECK(g_trees == 1 && g_empties == 2);
    g_edited = std::to_string(kMessage + 1);   // MessageLogger has edits, the slot comes a little later
    CHECK(build(kMessage + 1) && !build(kMessage));
    g_edited.clear();

    // No message id: a few now and then say nothing, once there were good ones.
    for (int i = 0; i < 100; i++) CHECK(!build(7));
    set_slot(kMessage, R"({"t":"x"})");
    CHECK(build(kMessage));
    // No env, no node: as Phoenix made it.
    CHECK(g_hook(0, 0x4242, 3, 4) == 0x4242 && g_hook(0x20000, 0, 3, 4) == 0);

    // The tree can't be built: an empty element, and off from then on.
    g_tree_ok = false;
    g_logs.clear();
    draw();
    CHECK(g_top_set == 0 && g_empties == 3 && g_logs.size() == 1);
    CHECK(!build(kMessage));
    g_tree_ok = true;
    g_failed = false;

    // Adding it faults: this message and all others as Phoenix made them.
    g_top_set = -1;
    g_add_faults = true;
    CHECK(!build(kMessage) || g_parents.size() < g_elements.size());
    CHECK(g_top_set == 0 && g_failed && !build(kMessage));
    g_add_faults = false;

    // A build with its ids elsewhere: off after 64 messages in a row, none of them touched.
    g_failed = false;
    g_drawn = false;
    g_hits = 0;
    g_misses = 0;
    g_top_set = -1;
    for (int i = 0; i < 64; i++) CHECK(!build(~0ull) && (g_top_set == 0) == (i == 63));
    CHECK(!build(kMessage));

    for (void* p : g_mem) free(p);
    printf("messagetop_native_test: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
