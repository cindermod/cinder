// Plugins' buttons in a message's hover bar (Vencord's MessagePopoverAPI): the slot "message-popover:<id>", filled by
// js/@api/MessagePopover.js for the message under the mouse.
//
// Phoenix builds the bar in steps that hand its node on: the frame, the extra buttons (Shift), the quick reactions, then
// react, edit, reply, ... and More. hover_bar_quick(bar, &env) -> bar is the quick reactions' step (0x7d29dd5 on
// 2.0.102170), run for every bar, also when it adds nothing. The detour adds one child after it (ui/node_slots.h), which
// is where Vencord has its buttons. env points to the message's id (fields.py hover_bar_quick_id).
//
// The bar is built for one message at a time, each time its row is drawn. Only that message's buttons are asked for, so
// plugins don't look at every message of the channel; they come a moment after the bar, on its left.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/node_slots.h"
void cinder_message_popover_shown(uint64_t id);   // core/js.cpp

namespace {

using u64 = uint64_t;
using StepFn = u64(__fastcall*)(u64 bar, u64 env, u64 a3, u64 a4);
StepFn g_orig = nullptr;
int64_t g_env_id = -1;
std::atomic<bool> g_wanted{false};   // a plugin has a button for the bar
std::atomic<u64> g_asked{0};         // the message JS was last told about
int g_misses = 0;                    // UI thread

NodeSlot g_slot{"message-popover:", "message popover", nullptr, nullptr};

bool read_id(u64 env, u64* id) {
    SEH_TRY {
        const u64* at = *(const u64* const*)(env + g_env_id);
        if ((u64)at < 0x10000) return false;
        *id = *at;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

u64 __fastcall quick_hook(u64 bar, u64 env, u64 a3, u64 a4) {
    u64 id = 0;
    const bool on = g_wanted.load(std::memory_order_relaxed) && !g_slot.off.load(std::memory_order_relaxed) && env >= 0x10000;
    if (on && (!read_id(env, &id) || !snowflake_like(id))) {
        id = 0;
        if (++g_misses == 16) node_slot_fail(g_slot, "message ids are not where expected");
    }
    bar = g_orig(bar, env, a3, a4);
    if (!id || !bar || !native_page_ready()) return bar;
    g_misses = 0;
    if (g_asked.exchange(id) != id) cinder_message_popover_shown(id);
    auto node = node_slot_for(g_slot, id);
    if (!node || !node->is_object()) return bar;
    const u64 with = node_slot_add(bar, g_slot, id, node_slot_version(node));
    if (with) return with;
    node_slot_fail(g_slot, "adding the buttons failed");
    return bar;   // the handle Phoenix's step returned (add_cached never returned)
}

}  // namespace

bool message_popover_on() { return g_orig && !g_slot.off.load(std::memory_order_relaxed); }

// From JS: whether any plugin has a button. The next bar asks again, also for the same message.
void message_popover_want(bool on) {
    g_asked = 0;
    g_wanted = on;
    native_page_request_redraw();
}

bool message_popover_install() {
    uint8_t* target = cinder_symbol_opt("hover_bar_quick");
    if (!target) { vp_log("message popover: hover_bar_quick not found on this build, plugins' message buttons off"); return false; }
    g_env_id = cinder_field("hover_bar_quick_id", -1);
    if (g_env_id < 0 || g_env_id > 0x100) {
        vp_log("message popover: the message id offset is unknown on this build, plugins' message buttons off");
        return false;
    }
    if (!node_slots_ready("message popover")) return false;
    MH_STATUS st = MH_CreateHook(target, (void*)&quick_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(target, "hover_bar_quick");
    vp_log("message popover: hover bar hook @ +%#llx: %s", (unsigned long long)(target - cinder_exe_base()), MH_StatusToString(st));
    return st == MH_OK;
}
