// Plugin elements above a message's text, under its author header, on macOS: the slot
// "message-top:<id>" (MessageLogger's edit history, where Vencord draws it). The port of
// ui/message_top.cpp; the design and the node API are described there and in
// docs/ui-inject-research.md section 11, the arm64 symbols and ABIs in docs/mac-ui-abi.md
// ("Above the message text").
//
// msg_text_build(x0 = parent node, x1 = &env) -> x0 node adds the message text to the content
// column under the header. The hook adds one child to that column first: a keyed element (as
// Phoenix's reaction bar does) whose closure builds the slot's tree with native_tree_build when
// Phoenix lays it out. On arm64 the closure returns its AnyElement through x8, so its vtable
// points at an entry stub that moves x8 to the first argument (cinder_mtop_call_entry).
#include "core/symbols.h"
#include "json.hpp"
#include "platform/mac/guard_mac.h"
#include "platform/mac/native_page_mac.h"
#include "plugins/messageLogger/logger.h"
#include "ui/native_page.h"
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <functional>
#include <memory>
#include <string>

#include "core/log.h"
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui_inject_mac.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                              // ui_inject_mac.cpp
bool ui_inject_message_top_wanted();                                              // ui_inject_mac.cpp
void cinder_message_top_set(bool on);                                             // core/js.cpp

extern "C" {
void* cinder_mtop_call_entry();   // asm below
void* cinder_mtop_call(void* out, const void* env, void* window, void* cx);
}

// Phoenix calls the closure as call(x8 = out, x0 = &env, x1 = window, x2 = cx) (the reaction bar's
// body 0x50f045c on 2.0.101652 keeps x8 as the out pointer and x0 as the env).
asm(R"(
.text
.p2align 2
.globl _cinder_mtop_call_entry
_cinder_mtop_call_entry:
    mov x3, x2
    mov x2, x1
    mov x1, x0
    mov x0, x8
    b _cinder_mtop_call
)");

namespace {

using u64 = uint64_t;
using TextBuildFn = u64 (*)(u64 parent, u64 env, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7);
using NewNodeFn = u64 (*)();
using AddCachedFn = u64 (*)(u64 node, void* element);
// Through mac_sret_thunk: keyed(out, &key String, RcBox*, closure vtable, &placeholder) runs
// keyed_element with x8 = out, x0 = &key, x1 = RcBox, x2 = vtable, x3 = &placeholder.
using KeyedFn = void* (*)(void* out, void* key, void* rc, const void* vtable, void* placeholder);

TextBuildFn g_orig = nullptr;
NewNodeFn g_new_node = nullptr;
AddCachedFn g_add_cached = nullptr;
KeyedFn g_keyed = nullptr;
int64_t g_props_id = 0;
std::atomic<bool> g_failed{false};
std::atomic<bool> g_drawn{false};
std::atomic<int> g_misses{0}, g_hits{0};
bool g_debug = false;

void fail(const char* why) {
    if (g_failed.exchange(true)) return;
    vp_log("message top: %s, elements above messages off (they stay under the message)", why);
    cinder_message_top_set(false);
}

std::shared_ptr<const nlohmann::json> slot_for(u64 id) {
    char name[48];
    snprintf(name, sizeof name, "message-top:%llu", (unsigned long long)id);
    return ui_inject_slot(name);
}

struct Env { u64 id; };
struct RcEnv { u64 strong, weak; Env env; };   // RcBox: Phoenix frees it with size 0x18, align 8

void arm() {
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
}

bool build_guarded(const nlohmann::json* node, void* out) {
    bool ok = false;
    return mac_guarded([&] { ok = native_tree_build(*node, out, &ui_inject_add_press); }) && ok;
}

bool empty_guarded(void* out) {
    bool ok = false;
    return mac_guarded([&] { ok = native_empty_element(out); }) && ok;
}

void closure_drop(void*) {}   // Env holds no resources

// Rust's dyn vtable: drop_in_place, size, align, then the Fn methods (call_once, call_mut, call).
const void* const kClosureVtable[6] = {(void*)&closure_drop, (void*)sizeof(Env), (void*)alignof(Env),
                                       (void*)&cinder_mtop_call_entry, (void*)&cinder_mtop_call_entry,
                                       (void*)&cinder_mtop_call_entry};

// Adds the keyed element to `parent` (moved in; the handle returned is the one to use). 0 on
// failure.
u64 add_element(u64 parent, u64 id, u64 version) {
    char key[64];
    int n = snprintf(key, sizeof key, "cinder-message-top-%llu-%llx", (unsigned long long)id, (unsigned long long)version);
    if (n <= 0 || n >= (int)sizeof key) return 0;
    // Phoenix takes over (and frees) the key String, the Rc and the placeholder's box.
    char* kbuf = (char*)native_alloc(1, (size_t)n);
    RcEnv* rc = (RcEnv*)native_alloc(8, sizeof(RcEnv));
    u64* box = (u64*)native_alloc(8, 8);
    if (!kbuf || !rc || !box) return 0;
    memcpy(kbuf, key, (size_t)n);
    rc->strong = 1;
    rc->weak = 1;
    rc->env.id = id;
    struct { u64 cap; char* ptr; u64 len; } skey{(u64)n, kbuf, (u64)n};
    alignas(16) uint8_t out[0x400] = {};           // the element: 0x160 bytes on 2.0.101652
    alignas(16) uint8_t placeholder[0x200] = {};   // 0xf8 bytes on 2.0.101652
    u64 r = 0;
    arm();
    bool ok = mac_guarded([&] {
        *box = g_new_node();
        ((u64*)placeholder)[0] = 5;   // the variant holding a boxed node, as the reaction bar's
        ((u64*)placeholder)[1] = (u64)box;
        g_keyed(out, &skey, rc, kClosureVtable, placeholder);
        r = g_add_cached(parent, out);
    });
    return ok ? r : 0;
}

bool read_id(u64 env, u64* id) {
    u64 props = 0;
    if (!mac_safe_read(&props, (const void*)(env + 8), 8) || props < 0x10000) return false;
    return mac_safe_read(id, (const void*)(props + (u64)g_props_id), 8);
}

bool snowflake_like(u64 id) {
    const u64 ms = id >> 22;
    const u64 now = (u64)time(nullptr) * 1000 - 1420070400000ull;
    return ms > 0 && ms < now + 86400000ull;
}

bool wants(u64 id, u64* version) {
    auto node = slot_for(id);
    if (node && node->is_object()) {
        *version = std::hash<std::string>{}(node->dump());
        return true;
    }
    *version = 0;
    return msglog_menu_state(std::to_string(id)).edited;
}

u64 text_hook(u64 parent, u64 env, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7) {
    if (g_failed.load(std::memory_order_relaxed) || !parent || env < 0x10000 || !ui_inject_message_top_wanted() ||
        !native_page_ready())
        return g_orig(parent, env, a2, a3, a4, a5, a6, a7);
    u64 id = 0;
    if (!read_id(env, &id) || !snowflake_like(id)) {
        if (g_hits.load() == 0 && g_misses.fetch_add(1) == 63) fail("message ids are not where expected");
        return g_orig(parent, env, a2, a3, a4, a5, a6, a7);
    }
    g_hits.fetch_add(1, std::memory_order_relaxed);
    if (g_debug) {   // test builds (CINDER_DEBUG_CMD=1): which messages are on screen
        static std::atomic<int> seen{0};
        static std::atomic<u64> last{0};
        if (last.exchange(id) != id && seen.fetch_add(1) < 400) vp_log("message top: debug: text of %llu built", (unsigned long long)id);
    }
    u64 version = 0;
    if (!wants(id, &version)) return g_orig(parent, env, a2, a3, a4, a5, a6, a7);
    u64 p = add_element(parent, id, version);
    if (!p) {
        // A fault inside Phoenix's node calls leaves `parent` in an unknown state; the text is
        // still built on it, as on Windows.
        fail("adding the element failed");
        return g_orig(parent, env, a2, a3, a4, a5, a6, a7);
    }
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("message top: element added above message %llu", (unsigned long long)id);
    return g_orig(p, env, a2, a3, a4, a5, a6, a7);
}

}  // namespace

// Called by Phoenix (through the entry stub) when it lays the element out: must always leave an
// AnyElement in `out`, also when a fault elsewhere has turned the native pages off since the element
// was added.
extern "C" void* cinder_mtop_call(void* out, const void* env, void*, void*) {
    arm();
    u64 id = ((const Env*)env)->id;
    std::shared_ptr<const nlohmann::json> node;
    if (!g_failed.load(std::memory_order_relaxed)) node = slot_for(id);
    const nlohmann::json* tree = node && node->is_object() ? node.get() : nullptr;
    if (tree ? build_guarded(tree, out) : empty_guarded(out)) {
        if (!g_drawn.exchange(true)) {
            vp_log("message top: drawn above message %llu", (unsigned long long)id);
            if (!g_failed) cinder_message_top_set(true);
        }
        return out;
    }
    fail(native_page_ready() ? "building the slot faulted" : "the native pages were turned off");
    if (tree && empty_guarded(out)) return out;
    static bool told = false;   // main thread
    if (!told) { told = true; vp_log("message top: an empty element faulted too"); }   // nothing valid to hand back
    return out;
}

// After native_page_init and ui_inject_mac_install (needs the native page functions).
bool message_top_mac_install() {
    void* text = cinder_symbol_opt("msg_text_build");
    void* nn = cinder_symbol_opt("ui_node_new_node");
    void* ac = cinder_symbol_opt("ui_node_add_cached");
    void* ke = cinder_symbol_opt("ui_node_keyed_element");
    if (!text || !nn || !ac || !ke) {
        vp_log("message top: symbols missing on this build, elements above messages off");
        return false;
    }
    g_props_id = cinder_field("content_props_message_id", kNoField);
    if (g_props_id == kNoField || g_props_id < 0 || g_props_id > 0x1000) {
        vp_log("message top: the message id offset is unknown on this build, elements above messages off");
        return false;
    }
    if (!native_page_ready()) {
        vp_log("message top: native elements are off, elements above messages off");
        return false;
    }
    const char* dbg = getenv("CINDER_DEBUG_CMD");
    g_debug = dbg && dbg[0] == '1';
    g_new_node = (NewNodeFn)nn;
    g_add_cached = (AddCachedFn)ac;
    g_keyed = (KeyedFn)mac_sret_thunk(ke);
    if (!g_keyed) {
        vp_log("message top: out of call thunks, elements above messages off");
        return false;
    }
    bool ok = cinder_hook("msg_text_build", (void*)&text_hook, (void**)&g_orig);
    vp_log("message top: text builder hook: %s (message id at props+%#llx)", ok ? "on" : "failed",
           (unsigned long long)g_props_id);
    return ok;
}
