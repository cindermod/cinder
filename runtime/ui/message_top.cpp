// Plugin elements above a message's text, under its author header: the slot "message-top:<id>"
// (MessageLogger's edit history, where Vencord draws it). js/@api/MessageAccessories.js fills it
// for accessories added with { top: true } once this hook has drawn; until then (and on any build
// or fault where it cannot) they stay under the message like the other accessories.
//
// Phoenix builds a message's content with its node API (Rc node handles; docs/ui-inject-research.md),
// not by returning GPUI elements, so the message:<id> way (wrapping a returned element) cannot reach
// inside it. msg_text_build(parent, &env) -> parent adds the message text, and what follows it, to
// the content column under the header (0x6baa7f2 on 2.0.101321, 0x6fdcfb6 on 2.0.101652). The
// detour adds one child to that column first (ui/node_slots.h). So the slot's elements sit between the
// header and the text, at the text's inset.
//
// The child is added for messages whose slot is set, and for messages MessageLogger has edits of
// (an edit is logged from the gateway before Phoenix redraws the message, but the slot is filled
// by the JS thread a little later).
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include "MinHook.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/node_slots.h"
#include "plugins/messageLogger/logger.h"

#include "core/log.h"
#include "core/hook_batch.h"
bool ui_inject_message_top_wanted();                                              // ui/ui_inject.cpp
void cinder_message_top_set(bool on);                                             // core/js.cpp

namespace {

using u64 = uint64_t;
using TextBuildFn = u64(__fastcall*)(u64 parent, u64 env, u64 a3, u64 a4);
TextBuildFn g_orig = nullptr;
int64_t g_props_id = 0x1f8;     // MessageContentProps' message id (fields.py content_props_message_id)
std::atomic<int> g_misses{0}, g_hits{0};

void drawn(u64 id);
void failed() { cinder_message_top_set(false); }   // the elements stay under the message then
NodeSlot g_slot{"message-top:", "message top", &drawn, &failed};
void drawn(u64 id) {   // once it has drawn, JS knows the slot works
    static bool told = false;
    if (told) return;
    told = true;
    vp_log("message top: drawn above message %llu", (unsigned long long)id);
    if (!g_slot.off) cinder_message_top_set(true);
}

bool read_id(u64 env, u64* id) {
    SEH_TRY {
        u64 props = *(const u64*)(env + 8);
        if (props < 0x10000) return false;
        *id = *(const u64*)(props + g_props_id);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// Whether this message gets the element: its slot is set, or MessageLogger has edits of it.
bool wants(u64 id, u64* version) {
    auto node = node_slot_for(g_slot, id);
    if (node && node->is_object()) {
        *version = node_slot_version(node);
        return true;
    }
    *version = 0;
    return msglog_menu_state(std::to_string(id)).edited;
}

u64 __fastcall text_hook(u64 parent, u64 env, u64 a3, u64 a4) {
    if (g_slot.off.load(std::memory_order_relaxed) || !parent || env < 0x10000 || !ui_inject_message_top_wanted() ||
        !native_page_ready())
        return g_orig(parent, env, a3, a4);
    u64 id = 0;
    if (!read_id(env, &id) || !snowflake_like(id)) {
        // a layout this build does not have: give up after a run of misses with no hit at all
        if (g_hits.load() == 0 && g_misses.fetch_add(1) == 63) node_slot_fail(g_slot, "message ids are not where expected");
        return g_orig(parent, env, a3, a4);
    }
    g_hits.fetch_add(1, std::memory_order_relaxed);
    u64 version = 0;
    if (!wants(id, &version)) return g_orig(parent, env, a3, a4);
    u64 p = node_slot_add(parent, g_slot, id, version);
    if (!p) {
        node_slot_fail(g_slot, "adding the element failed");
        return g_orig(parent, env, a3, a4);   // the handle Phoenix passed (add_cached never returned)
    }
    return g_orig(p, env, a3, a4);
}

}  // namespace

bool message_top_install(uint8_t* exe) {
    if (!exe) return false;
    // Every function comes from the symbol map (Windows and Linux; macOS has platform/mac/message_top_mac.cpp).
    uint8_t* target = cinder_symbol_opt("msg_text_build");
    if (!target) { vp_log("message top: msg_text_build not found on this build, elements above messages off"); return false; }
    g_props_id = cinder_field("content_props_message_id", 0x1f8);
    if (g_props_id == kNoField || g_props_id < 0 || g_props_id > 0x1000) {
        vp_log("message top: the message id offset is unknown on this build, elements above messages off");
        return false;
    }
    if (!node_slots_ready("message top")) return false;
    MH_STATUS st = MH_CreateHook(target, (void*)&text_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(target, "msg_text_build");
    vp_log("message top: text builder hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}
