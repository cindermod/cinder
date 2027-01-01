// Plugins' buttons in a message's hover bar (Vencord's MessagePopoverAPI): the slot "message-popover:<id>", filled by
// js/@api/MessagePopover.js for the message under the mouse.
//
// Phoenix builds the bar in steps that hand its node on: the frame, the extra buttons (Shift), the quick reactions, then
// react, edit, reply, ... and More. hover_bar_quick(bar, &env) -> bar is the quick reactions' step (0x7d29dd5 on
// 2.0.102170), run for every bar, also when it adds nothing. The detour adds one child after it (ui/node_slots.h), which
// is where Vencord has its buttons. env points to the message's id (fields.py hover_bar_quick_id).
//
// Phoenix builds the bar in every frame, for every message the mouse has been on since its row came on screen: after moving
// over seven messages that is seven bars a frame. Only those messages' buttons are asked for, so plugins don't look at
// every message of the channel, and each once for as long as its bar is built (Bars). JS answers with a slot, which asks
// for a frame. If that frame asked again, the next would follow from it, and so on: it took Phoenix's whole UI thread.
// The buttons come a moment after the bar. What Discord has on the left of them would then move under the mouse, so the
// slot "message-popover-place" keeps their place, which is equally wide for every message.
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
void cinder_message_popover_shown(uint64_t id, bool shown);   // core/js.cpp
void modal_refresh_bar();                                     // ui/modal.cpp

namespace {

using u64 = uint64_t;
using StepFn = u64(__fastcall*)(u64 bar, u64 env, u64 a3, u64 a4);
StepFn g_orig = nullptr;
int64_t g_env_id = -1;
std::atomic<bool> g_wanted{false};   // a plugin has a button for the bar
std::atomic<bool> g_ask_again{false};
int g_misses = 0;                    // UI thread

NodeSlot g_slot{"message-popover:", "message popover", nullptr, nullptr, "message-popover-place"};

// The messages whose bar Phoenix builds, as JS was told. UI thread only.
class Bars {
public:
    static constexpr int kMax = 128;     // more than are on screen
    static constexpr u64 kStale = 8;     // a bar not built for so many rounds is gone

    // This message's bar is built: JS is told of a new one. When all kMax are still built, a further one has no buttons: to
    // drop one for it would ask for that one again in the same frame.
    void built(u64 id) {
        for (int i = 0; i < count_; i++) {
            if (bars_[i].id != id) continue;
            if (bars_[i].round == round_) round_++;   // the second time in this round: the next one
            bars_[i].round = round_;
            return;
        }
        for (int i = count_; i-- > 0;) {
            if (round_ - bars_[i].round <= kStale) continue;
            cinder_message_popover_shown(bars_[i].id, false);
            bars_[i] = bars_[--count_];
        }
        if (count_ == kMax) return;
        bars_[count_++] = {id, round_};
        cinder_message_popover_shown(id, true);
    }
    void clear() { count_ = 0; }

private:
    struct Bar { u64 id, round; };
    Bar bars_[kMax] = {};
    int count_ = 0;
    u64 round_ = 1;   // about one a frame: in each, every bar is built
};
Bars g_bars;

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
    if (g_ask_again.exchange(false)) g_bars.clear();
    g_bars.built(id);
    auto node = node_slot_for(g_slot, id);
    if (!node || !node->is_object()) return bar;
    const u64 with = node_slot_add(bar, g_slot, id, node_slot_version(node));
    if (with) return with;
    node_slot_fail(g_slot, "adding the buttons failed");
    return bar;   // the handle Phoenix's step returned (add_cached never returned)
}

}  // namespace

bool message_popover_on() { return g_orig && !g_slot.off.load(std::memory_order_relaxed); }

// From JS, which knows no messages then: whether any plugin has a button.
void message_popover_want(bool on) {
    g_ask_again = true;
    g_wanted = on;
    modal_refresh_bar();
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
