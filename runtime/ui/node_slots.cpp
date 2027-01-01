// See node_slots.h. A keyed element (Phoenix's own reaction bar is one) whose closure builds the slot's tree with
// native_tree_build when Phoenix lays it out.
#include <windows.h>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <string>
#include "core/seh.h"
#include "core/symbols.h"
#include "core/log.h"
#include "ui/native_page.h"
#include "ui/node_slots.h"
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                              // ui/ui_inject.cpp

namespace {

using u64 = uint64_t;
using NewNodeFn = u64(__fastcall*)();
using AddCachedFn = u64(__fastcall*)(u64 node, void* element);
// keyed_element(out, &key String, Rc<env> (the RcBox), closure vtable, &placeholder) -> out
using KeyedFn = void*(__fastcall*)(void* out, void* key, void* rc, const void* vtable, void* placeholder);

NewNodeFn g_new_node = nullptr;
AddCachedFn g_add_cached = nullptr;
KeyedFn g_keyed = nullptr;

// ---- the element: Rc<dyn Fn(&mut Window, &mut App) -> AnyElement> over { message id, place } ----------
struct Env { u64 id; NodeSlot* slot; };
struct RcEnv { u64 strong, weak; Env env; };   // RcBox: Phoenix frees it with the size and alignment of the vtable

bool build_guarded(const nlohmann::json* node, void* out) {
    SEH_TRY {
        return native_tree_build(*node, out, &ui_inject_add_press);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

bool empty_guarded(void* out) {
    SEH_TRY { return native_empty_element(out); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Called by Phoenix when it lays the element out: must always leave an AnyElement in `out`, also when
// a fault elsewhere has turned the native pages off since the element was added.
void* __fastcall closure_call(void* out, const Env* env, void* /*window*/, void* /*cx*/) {
    NodeSlot& slot = *env->slot;
    std::shared_ptr<const nlohmann::json> node;
    if (!slot.off.load(std::memory_order_relaxed)) node = node_slot_for(slot, env->id);
    const nlohmann::json* tree = node && node->is_object() ? node.get() : nullptr;
    if (tree ? build_guarded(tree, out) : empty_guarded(out)) {
        if (slot.drawn) slot.drawn(env->id);
        return out;
    }
    node_slot_fail(slot, native_page_ready() ? "building the slot faulted" : "the native pages were turned off");
    if (tree && empty_guarded(out)) return out;
    static bool told = false;
    if (!told) { told = true; vp_log("%s: an empty element faulted too", slot.what); }   // nothing valid to hand back
    return out;
}
void __fastcall closure_drop(void*) {}   // Env holds no resources

// Rust's dyn vtable: drop_in_place, size, align, then the Fn methods (call_once, call_mut, call).
const void* const kClosureVtable[6] = {(void*)&closure_drop, (void*)sizeof(Env), (void*)alignof(Env),
                                       (void*)&closure_call, (void*)&closure_call, (void*)&closure_call};

}  // namespace

bool node_slots_ready(const char* what) {
    struct Fn { const char* sym; void** out; };
    const Fn fns[] = {
        {"ui_node_new_node", (void**)&g_new_node},
        {"ui_node_add_cached", (void**)&g_add_cached},
        {"ui_node_keyed_element", (void**)&g_keyed},
    };
    for (const Fn& f : fns) {
        if (!*f.out) *f.out = cinder_symbol_opt(f.sym);
        if (!*f.out) { vp_log("%s: %s not found on this build, off", what, f.sym); return false; }
    }
    if (!native_page_ready()) { vp_log("%s: native elements are off, off", what); return false; }
    return true;
}

std::shared_ptr<const nlohmann::json> node_slot_for(const NodeSlot& slot, u64 id) {
    if (!id) return ui_inject_slot(slot.prefix);
    char name[64];
    snprintf(name, sizeof name, "%s%llu", slot.prefix, (unsigned long long)id);
    auto node = ui_inject_slot(name);
    return (node && node->is_object()) || !slot.instead ? node : ui_inject_slot(slot.instead);
}

u64 node_slot_version(const std::shared_ptr<const nlohmann::json>& node) { return std::hash<std::string>{}(node->dump()); }

void node_slot_fail(NodeSlot& slot, const char* why) {
    if (slot.off.exchange(true)) return;
    vp_log("%s: %s, off", slot.what, why);
    if (slot.failed) slot.failed();
}

u64 node_slot_add(u64 parent, NodeSlot& slot, u64 id, u64 version) {
    char key[96];
    int n = snprintf(key, sizeof key, "cinder-%s%llu-%llx", slot.prefix, (unsigned long long)id, (unsigned long long)version);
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
    rc->env.slot = &slot;
    struct { u64 cap; char* ptr; u64 len; } skey{(u64)n, kbuf, (u64)n};
    alignas(16) uint8_t out[0x400] = {};
    alignas(16) uint8_t placeholder[0x200] = {};   // 0xe0 bytes on 2.0.101321, 0xf8 on 2.0.101652
    SEH_TRY {
        *box = g_new_node();
        ((u64*)placeholder)[0] = 5;   // the variant holding a boxed node, as the reaction bar's
        ((u64*)placeholder)[1] = (u64)box;
        g_keyed(out, &skey, rc, kClosureVtable, placeholder);
        return g_add_cached(parent, out);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return 0;
    }
}

// A message id is a snowflake: a millisecond timestamp since 2015 in the top 42 bits.
bool snowflake_like(u64 id) {
    const u64 ms = id >> 22;
    const u64 now = (u64)time(nullptr) * 1000 - 1420070400000ull;
    return ms > 0 && ms < now + 86400000ull;
}
