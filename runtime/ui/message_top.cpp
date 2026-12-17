// Plugin elements above a message's text, under its author header: the slot "message-top:<id>"
// (MessageLogger's edit history, where Vencord draws it). js/@api/MessageAccessories.js fills it
// for accessories added with { top: true } once this hook has drawn; until then (and on any build
// or fault where it cannot) they stay under the message like the other accessories.
//
// Phoenix builds a message's content with its node API (Rc node handles; docs/ui-inject-research.md),
// not by returning GPUI elements, so the message:<id> way (wrapping a returned element) cannot reach
// inside it. msg_text_build(parent, &env) -> parent adds the message text, and what follows it, to
// the content column under the header (0x6baa7f2 on 2.0.101321, 0x6fdcfb6 on 2.0.101652). The
// detour adds one child to that column first: a keyed element (Phoenix's own reaction bar is one)
// whose closure builds the slot's tree with native_tree_build when Phoenix lays it out. So the
// slot's elements sit between the header and the text, at the text's inset.
//
// The child is added for messages whose slot is set, and for messages MessageLogger has edits of
// (an edit is logged from the gateway before Phoenix redraws the message, but the slot is filled
// by the JS thread a little later). The closure reads the slot each time it runs, and draws
// nothing while it is empty.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <memory>
#include <string>
#include "MinHook.h"
#include "json.hpp"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "plugins/messageLogger/logger.h"

extern void vp_log(const char* fmt, ...);
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                              // ui/ui_inject.cpp
bool ui_inject_message_top_wanted();                                              // ui/ui_inject.cpp
void cinder_message_top_set(bool on);                                             // core/js.cpp

namespace {

using u64 = uint64_t;
using TextBuildFn = u64(__fastcall*)(u64 parent, u64 env, u64 a3, u64 a4);
using NewNodeFn = u64(__fastcall*)();
using AddCachedFn = u64(__fastcall*)(u64 node, void* element);
// keyed_element(out, &key String, Rc<env> (the RcBox), closure vtable, &placeholder) -> out
using KeyedFn = void*(__fastcall*)(void* out, void* key, void* rc, const void* vtable, void* placeholder);

TextBuildFn g_orig = nullptr;
NewNodeFn g_new_node = nullptr;
AddCachedFn g_add_cached = nullptr;
KeyedFn g_keyed = nullptr;
int64_t g_props_id = 0x1f8;     // MessageContentProps' message id (fields.py content_props_message_id)
std::atomic<bool> g_failed{false};
std::atomic<bool> g_drawn{false};   // the closure has built a tree once: tells JS the slot works
std::atomic<int> g_misses{0}, g_hits{0};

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

// ---- the element: Rc<dyn Fn(&mut Window, &mut App) -> AnyElement> over { message id } ----------
struct Env { u64 id; };
struct RcEnv { u64 strong, weak; Env env; };   // RcBox: Phoenix frees it with size 0x18, align 8

bool build_guarded(const nlohmann::json* node, void* out) {
    __try {
        return native_tree_build(*node, out, &ui_inject_add_press);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// Called by Phoenix when it lays the element out: must always leave an AnyElement in `out`.
void* __fastcall closure_call(void* out, const Env* env, void* /*window*/, void* /*cx*/) {
    static const nlohmann::json kEmpty = nlohmann::json::object();
    std::shared_ptr<const nlohmann::json> node;
    if (!g_failed.load(std::memory_order_relaxed)) node = slot_for(env->id);
    const nlohmann::json* tree = node && node->is_object() ? node.get() : &kEmpty;
    if (build_guarded(tree, out)) {
        if (!g_drawn.exchange(true)) {
            vp_log("message top: drawn above message %llu", (unsigned long long)env->id);
            if (!g_failed) cinder_message_top_set(true);
        }
        return out;
    }
    fail("building the slot faulted");
    if (tree != &kEmpty && build_guarded(&kEmpty, out)) return out;
    vp_log("message top: an empty element faulted too");   // nothing valid to hand back
    return out;
}
void __fastcall closure_drop(void*) {}   // Env holds no resources

// Rust's dyn vtable: drop_in_place, size, align, then the Fn methods (call_once, call_mut, call).
const void* const kClosureVtable[6] = {(void*)&closure_drop, (void*)sizeof(Env), (void*)alignof(Env),
                                       (void*)&closure_call, (void*)&closure_call, (void*)&closure_call};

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
    alignas(16) uint8_t out[0x400] = {};
    alignas(16) uint8_t placeholder[0x200] = {};   // 0xe0 bytes on 2.0.101321, 0xf8 on 2.0.101652
    __try {
        *box = g_new_node();
        ((u64*)placeholder)[0] = 5;   // the variant holding a boxed node, as the reaction bar's
        ((u64*)placeholder)[1] = (u64)box;
        g_keyed(out, &skey, rc, kClosureVtable, placeholder);
        return g_add_cached(parent, out);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return 0;
    }
}

bool read_id(u64 env, u64* id) {
    __try {
        u64 props = *(const u64*)(env + 8);
        if (props < 0x10000) return false;
        *id = *(const u64*)(props + g_props_id);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// A message id is a snowflake: a millisecond timestamp since 2015 in the top 42 bits.
bool snowflake_like(u64 id) {
    const u64 ms = id >> 22;
    const u64 now = (u64)time(nullptr) * 1000 - 1420070400000ull;
    return ms > 0 && ms < now + 86400000ull;
}

// Whether this message gets the element: its slot is set, or MessageLogger has edits of it.
bool wants(u64 id, u64* version) {
    auto node = slot_for(id);
    if (node && node->is_object()) {
        *version = std::hash<std::string>{}(node->dump());
        return true;
    }
    *version = 0;
    return msglog_menu_state(std::to_string(id)).edited;
}

u64 __fastcall text_hook(u64 parent, u64 env, u64 a3, u64 a4) {
    if (g_failed.load(std::memory_order_relaxed) || !parent || env < 0x10000 || !ui_inject_message_top_wanted() ||
        !native_page_ready())
        return g_orig(parent, env, a3, a4);
    u64 id = 0;
    if (!read_id(env, &id) || !snowflake_like(id)) {
        // a layout this build does not have: give up after a run of misses with no hit at all
        if (g_hits.load() == 0 && g_misses.fetch_add(1) == 63) fail("message ids are not where expected");
        return g_orig(parent, env, a3, a4);
    }
    g_hits.fetch_add(1, std::memory_order_relaxed);
    u64 version = 0;
    if (!wants(id, &version)) return g_orig(parent, env, a3, a4);
    u64 p = add_element(parent, id, version);
    if (!p) {
        fail("adding the element failed");
        return g_orig(parent, env, a3, a4);   // the handle Phoenix passed (add_cached never returned)
    }
    return g_orig(p, env, a3, a4);
}

}  // namespace

bool message_top_install(uint8_t* exe) {
    if (!exe) return false;
    // Fixed addresses are 2.0.101321's; other builds take every function from the symbol map.
    struct Fn { const char* sym; uint32_t rva; uint8_t head[16]; void** out; };
    Fn fns[] = {
        {"msg_text_build", 0x6baa7f2, {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0x68}, nullptr},
        {"ui_node_new_node", 0x226ae10, {0xe9,0x9b,0x9a,0x3e,0x06,0xcc,0xcc,0xcc,0xcc,0xcc,0xcc,0xcc,0xcc,0xcc,0xcc,0xcc}, (void**)&g_new_node},
        {"ui_node_add_cached", 0x8197bb1, {0x55,0x56,0x48,0x83,0xec,0x58,0x48,0x8d,0x6c,0x24,0x50,0x48,0xc7,0x45,0x00,0xfe}, (void**)&g_add_cached},
        {"ui_node_keyed_element", 0xa12d567, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x48,0x01,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}, (void**)&g_keyed},
    };
    const bool base = cinder_is_baseline();
    uint8_t* target = nullptr;
    for (Fn& f : fns) {
        uint8_t* p = cinder_symbol_opt(f.sym);
        if (!p && base && memcmp(exe + f.rva, f.head, 16) == 0) p = exe + f.rva;
        if (!p) { vp_log("message top: %s not found on this build, elements above messages off", f.sym); return false; }
        if (f.out) *f.out = p; else target = p;
    }
    g_props_id = cinder_field("content_props_message_id", 0x1f8);
    if (g_props_id == kNoField || g_props_id < 0 || g_props_id > 0x1000) {
        vp_log("message top: the message id offset is unknown on this build, elements above messages off");
        return false;
    }
    if (!native_page_ready()) { vp_log("message top: native elements are off, elements above messages off"); return false; }
    MH_STATUS st = MH_CreateHook(target, (void*)&text_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("message top: text builder hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}
