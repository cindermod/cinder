// Cinder's slash commands (@api/Commands) from Phoenix's message box. See docs/composer-submit-research.md.
//
// Enter in the composer reaches submit_classify (0xf1349a4 on 2.0.101321):
//   SubmitOutcome* f(SubmitOutcome* out /*0x48 B*/, void* client, u64 channel_id, const char* text, size_t len)
// which asks the client core what the text is (a message, an application command, nothing...).
// Text starting with "/" that names a Cinder command is handed to JS instead, and the outcome is
// Phoenix's own "nothing to send" (tag 4): Phoenix then clears the message box, draft and reply bar.
// Before that, a message that a plugin refuses (refuseSend: ShowHiddenChannels' hidden channels) or
// that a pre-send listener cancels at Enter (@api/MessageEvents preSend) gets tag 3, "nothing"
// without clearing: the text, the attachments and the reply bar stay as they were, and nothing is
// sent or shown as pending (docs/composer-submit-research.md section 3).
//
// Phoenix asks submit_classify in one more place, for a GIF picked in the picker, and there
// it sends the message whatever the outcome says (all but a rate limit). autocomplete_enter is also asked
// by other text boxes (a message being edited), where "false" goes on to save. On Linux the symbol map has
// where the message box's own two calls return to, and only those are answered here; the others get
// Phoenix's answer. The checks on the message's request hold for a picked GIF, as ever.
#include <windows.h>
#include "core/seh.h"
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>
#include "MinHook.h"
#include "core/symbols.h"
#include "core/enter_guard.h"

#include "core/log.h"
#include "core/hook_batch.h"
int cinder_js_run_command(const std::string& text, uint64_t channel_id);    // core/js.cpp: 0 not one, 1 ran, 2 keep the text
bool cinder_js_has_command(const std::string& text);                       // core/js.cpp
bool cinder_js_too_long_command(const std::string& text);                  // core/js.cpp
bool cinder_js_refuse_send(const std::string& text, uint64_t channel_id);  // core/js.cpp
int cinder_js_pre_send(const std::string& text, uint64_t channel_id);      // core/js.cpp: 0 send, 1 cancelled, 2 held
void cinder_set_composer_at_enter(bool on);                                // core/js.cpp
bool ui_inject_box_text(const void* handle, void* app, std::string* out);  // ui/ui_inject.cpp
bool ui_inject_pane_text(const void* pane, uint64_t cx, std::string* out);
uint64_t ui_inject_pane_channel(const void* pane);
void ui_inject_set_box_listener(void (*fn)(uint64_t channel, const std::string& text));

namespace {

constexpr uint64_t kOutcomeNothing = 4;   // nothing to send: Phoenix clears the box
constexpr uint64_t kOutcomeKeep = 3;      // nothing, the box left as it is
constexpr size_t kOutcomeSize = 0x48;

// It takes 5 arguments; a6 and a7 are passed on in case a new Discord adds some.
using Classify = void* (__fastcall*)(void* out, void* client, uint64_t channel, const char* text, size_t len, uint64_t a6, uint64_t a7);
Classify g_orig = nullptr;
// Where the message box's Enter goes on after its call of each (null: not told apart, on Windows).
const void* g_submit_ret = nullptr;
const void* g_change_ret = nullptr;
// The submit hook is in. Without it a command that goes past Phoenix's pickers would be posted, so then
// the hooks below change nothing.
std::atomic<bool> g_submit_in{false};

// A command chosen from Phoenix's own list, by channel (UI thread only): the box then shows whose it is
// and what it asks for, so Enter is Phoenix's, also when one of Cinder's has the same name. It holds while
// the box starts with that name.
struct Picked { uint64_t channel; std::string name; };
std::vector<Picked> g_picked;
bool g_boxes_drawn = false;   // box_drawn is told of them; without that a choice would never end, so none is kept
bool g_submitted = false;   // submit_classify was asked since it was last set to false (UI thread only)
constexpr size_t kMostPicked = 32;

// "/name" at the start of a text, "" when it starts otherwise.
std::string first_word(const std::string& s) {
    const size_t i = enter_start(s);
    if (i >= s.size() || s[i] != '/') return {};
    size_t e = i;
    while (e < s.size() && !enter_space(s, e)) e++;
    return s.substr(i, e - i);
}

void unpick(uint64_t channel) { std::erase_if(g_picked, [&](const Picked& p) { return p.channel == channel; }); }

void pick(uint64_t channel, const std::string& text) {
    std::string name = first_word(text);
    if (!channel || !g_boxes_drawn || name.size() < 2) return;
    unpick(channel);
    if (g_picked.size() >= kMostPicked) g_picked.erase(g_picked.begin());
    g_picked.push_back({channel, std::move(name)});
}

// channel 0: in any of them
bool picked(uint64_t channel, const std::string& text) {
    if (g_picked.empty()) return false;
    const std::string name = first_word(text);
    return std::any_of(g_picked.begin(), g_picked.end(), [&](const Picked& p) { return (!channel || p.channel == channel) && p.name == name; });
}

// Each time a chat bar is built: a box that starts otherwise (sent, emptied, typed anew) has no chosen command.
void box_drawn(uint64_t channel, const std::string& text) {
    g_boxes_drawn = channel != 0;
    if (g_picked.empty()) return;
    if (!channel) g_picked.clear();   // boxes can't be read any more
    else if (!picked(channel, text)) unpick(channel);
}

bool read_text(const char* t, size_t n, std::string* out) {
    SEH_TRY {
        out->assign(t, n);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void* keep(void* out) {
    memset(out, 0, kOutcomeSize);
    *(uint64_t*)out = kOutcomeKeep;
    return out;
}

void* __fastcall classify_hook(void* out, void* client, uint64_t channel, const char* text, size_t len, uint64_t a6, uint64_t a7) {
    if (g_submit_ret && _ReturnAddress() != g_submit_ret) {
        static std::atomic<int> other{0};
        if (other.fetch_add(1) < 5) vp_log("composer: not Enter in the message box (a picked GIF), left to Phoenix");
        return g_orig(out, client, channel, text, len, a6, a7);
    }
    g_submitted = true;
    std::string all;
    // All of it, whatever its length: the plugins' checks below hold for a long message too.
    bool have = out && text && channel && len > 0 && read_text(text, len, &all);
    if (have && cinder_js_refuse_send(all, channel)) {
        static std::atomic<int> refused{0};
        if (refused.fetch_add(1) < 10) vp_log("composer: refused by a plugin (%zu bytes), kept in the box", len);
        return keep(out);
    }
    // Everything that goes to Phoenix passes the plugins' check first. Also "/..." that isn't Cinder's:
    // only Phoenix knows whether it is a command of Discord or a bot, or is sent as a message. Its text
    // goes on as it was typed (a plugin's changes are for the message request), so a command stays as it is.
    auto to_phoenix = [&]() -> void* {
        int kept = have ? cinder_js_pre_send(all, channel) : 0;
        if (!kept) return g_orig(out, client, channel, text, len, a6, a7);
        static std::atomic<int> logged_kept{0};
        if (logged_kept.fetch_add(1) < 10)
            vp_log(kept == 2 ? "composer: held for a slow check at Enter (%zu bytes), kept in the box"
                             : "composer: cancelled by a plugin at Enter (%zu bytes), kept in the box", len);
        return keep(out);
    };
    size_t i = have ? enter_start(all) : 0;
    if (!have || i >= all.size() || all[i] != '/' || picked(channel, all)) return to_phoenix();
    // Only "/..." of a length Discord takes as a message is run as a command.
    if (enter_characters(all) > kEnterMaxCharacters) return cinder_js_too_long_command(all) ? keep(out) : to_phoenix();
    int ran = cinder_js_run_command(all, channel);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 10) vp_log("composer: \"/...\" (%zu bytes) -> %s", len, ran == 1 ? "Cinder command" : ran ? "Cinder command, not run: kept in the box" : "Phoenix");
    if (ran == 2) return keep(out);
    if (!ran) return to_phoenix();
    memset(out, 0, kOutcomeSize);
    *(uint64_t*)out = kOutcomeNothing;
    return out;
}

// Before it reads the text, pane_send asks autocomplete_enter (0x69a40a0, bool f(&Entity<RichTextState>,
// &Window, &App)) whether the message box still has a change of its own to make, and returns without
// sending when that is true. Not for a Cinder command: pane_send goes on to submit, where
// classify_hook runs the command and Phoenix clears the box. The text comes from the box itself
// (handle); when it can't be read, the Enter is Phoenix's.
using AutocompleteEnter = bool (__fastcall*)(void* handle, void* window, void* app);
AutocompleteEnter g_orig_ac = nullptr;

bool __fastcall autocomplete_hook(void* handle, void* window, void* app) {
    if (!g_submit_in || (g_change_ret && _ReturnAddress() != g_change_ret)) return g_orig_ac(handle, window, app);
    std::string d;
    if (!ui_inject_box_text(handle, app, &d)) return g_orig_ac(handle, window, app);
    size_t i = enter_start(d);
    static std::atomic<int> seen{0};
    if (i < d.size() && d[i] == '/' && seen.fetch_add(1) < 5)
        vp_log("composer: Enter on \"/...\", %zu bytes", d.size());
    if (i < d.size() && d[i] == '/' && !picked(0, d) && cinder_js_has_command(d)) {
        static std::atomic<int> logged{0};
        if (logged.fetch_add(1) < 5) vp_log("composer: Cinder command, sent as typed");
        return false;
    }
    return g_orig_ac(handle, window, app);
}

// Enter with a row of the "/" picker highlighted never gets that far: picker_enter (0x614828e on
// 2.0.101989) chooses the row, and Phoenix highlights the first one by itself, so "/preview a" ran a
// bot's "/mix". With no row highlighted the same function closes the picker and calls pane_send. So for
// a Cinder command that is typed in full the highlighted row is set past the last one, and Phoenix does
// the rest. Not after the arrow keys: then the row was chosen on purpose. Tab and a click are not
// touched, and neither are the pickers for a command's options (their kind is not "/").
// docs/composer-submit-research.md section 8.
// Both give back what Phoenix's function left in the register: they return nothing today, but a neighbour
// in the same table returns a bool.
using PickerEnter = uint64_t (__fastcall*)(uint8_t* pane, void* window, uint64_t cx);
using PickerMove = uint64_t (__fastcall*)(uint8_t* pane, int64_t delta, uint64_t cx);
PickerEnter g_orig_enter = nullptr;
PickerMove g_orig_move = nullptr;
int64_t g_picker_state = kNoField, g_picker_index = kNoField, g_picker_kind = kNoField;
constexpr uint32_t kPickerClosed = 2;
// The row the arrow keys last went to in the "/" picker, and the text it was open for (UI thread only).
std::string g_moved_text;
uint64_t g_moved_row = 0;

// Whether the picker lists commands, and its highlighted row.
bool lists_commands(const uint8_t* pane, uint64_t* row) {
    SEH_TRY {
        if (*(const uint32_t*)(pane + g_picker_state) == kPickerClosed || *(const uint32_t*)(pane + g_picker_kind) != '/') return false;
        *row = *(const uint64_t*)(pane + g_picker_index);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool highlight_nothing(uint8_t* pane) {
    SEH_TRY {
        *(uint64_t*)(pane + g_picker_index) = UINT64_MAX;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

uint64_t __fastcall picker_move_hook(uint8_t* pane, int64_t delta, uint64_t cx) {
    const uint64_t r = g_orig_move(pane, delta, cx);
    std::string text;
    uint64_t row = 0;
    // Only the "/" picker's text is read. Reading it also checks that this is the pane we know.
    if (pane && lists_commands(pane, &row) && ui_inject_pane_text(pane, cx, &text)) {
        g_moved_text = text;
        g_moved_row = row;
    }
    return r;
}

uint64_t __fastcall picker_enter_hook(uint8_t* pane, void* window, uint64_t cx) {
    std::string text;
    uint64_t row = 0, channel = 0;
    if (g_submit_in && pane && lists_commands(pane, &row) && ui_inject_pane_text(pane, cx, &text)) {
        channel = ui_inject_pane_channel(pane);
        const bool chosen = !text.empty() && text == g_moved_text && row == g_moved_row;
        g_moved_text.clear();
        const size_t i = enter_start(text);
        if (!chosen && i < text.size() && text[i] == '/' && cinder_js_has_command(text)) {
            const bool ok = highlight_nothing(pane);
            if (ok) { unpick(channel); channel = 0; }
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 5)
                vp_log("composer: Cinder command, the command picker's row %s", ok ? "skipped" : "could not be skipped");
        }
    }
    g_submitted = false;
    const uint64_t r = g_orig_enter(pane, window, cx);
    // No send: a row was chosen, and its name is in the box.
    if (channel && !g_submitted && ui_inject_pane_text(pane, cx, &text)) pick(channel, text);
    return r;
}

#ifdef __linux__
// Every row chosen with Enter, Tab or a click ends in picker_accept (elsewhere a command chosen with Tab or
// a click isn't noticed yet). It is asked for all pickers, so only a box that held nothing but the
// start of a command counts: a name or an emoji chosen behind Cinder's "/hi " leaves the command Cinder's.
// The query's text and length, what is known of the row, the window and the context (on the stack) go on as they came.
using PickerAccept = uint64_t (__fastcall*)(uint8_t* pane, void* row, uint64_t query, uint64_t query_len, void* how, void* window, uint64_t cx);
PickerAccept g_orig_accept = nullptr;

uint64_t __fastcall picker_accept_hook(uint8_t* pane, void* row, uint64_t query, uint64_t query_len, void* how, void* window, uint64_t cx) {
    std::string before, after;
    const bool command = g_submit_in && pane && ui_inject_pane_text(pane, cx, &before) && !before.empty() && first_word(before) == before;
    const uint64_t r = g_orig_accept(pane, row, query, query_len, how, window, cx);
    if (command && ui_inject_pane_text(pane, cx, &after)) pick(ui_inject_pane_channel(pane), after);
    return r;
}
#endif

// Both or neither: without the arrow keys a bot command with a Cinder command's name could no longer be
// chosen with the keyboard.
void picker_install() {
    uint8_t* enter = cinder_symbol_opt("picker_enter");
    uint8_t* move = cinder_symbol_opt("picker_move");
    g_picker_state = cinder_field_opt("picker_state", kNoField);
    g_picker_index = cinder_field_opt("picker_index", kNoField);
    g_picker_kind = cinder_field_opt("picker_kind", kNoField);
    if (!enter || !move || g_picker_state <= 0 || g_picker_index <= 0 || g_picker_kind <= 0) {
        vp_log("composer: the command picker's Enter not found on this build, a highlighted bot command goes first");
        return;
    }
    HookUnit unit;
    MH_STATUS st = MH_CreateHook(move, (void*)&picker_move_hook, (void**)&g_orig_move);
    if (st == MH_OK) st = MH_CreateHook(enter, (void*)&picker_enter_hook, (void**)&g_orig_enter);
    if (st == MH_OK) st = cinder_enable_hook(move);
    if (st == MH_OK) st = cinder_enable_hook(enter);
    if (st != MH_OK) cinder_hooks_unit_fail();
    if (st == MH_OK) ui_inject_set_box_listener(&box_drawn);
    vp_log("composer: Enter in the command picker @ +%#llx: %s", (unsigned long long)(enter - cinder_exe_base()), MH_StatusToString(st));
#ifdef __linux__
    if (st != MH_OK) return;
    uint8_t* accept = cinder_symbol_opt("picker_accept");
    MH_STATUS sa = accept ? MH_CreateHook(accept, (void*)&picker_accept_hook, (void**)&g_orig_accept) : MH_ERROR_NOT_EXECUTABLE;
    if (sa == MH_OK) sa = cinder_enable_hook(accept);
    vp_log("composer: a command chosen with Tab or a click: %s", accept ? MH_StatusToString(sa) : "not found on this build, one of Cinder's with the same name goes first");
#endif
}

}  // namespace

bool composer_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* target = cinder_symbol_opt("submit_classify");
    if (!target) { vp_log("composer: submit_classify not found on this build, slash commands off"); return false; }
    g_submit_ret = cinder_symbol_opt("submit_classify_ret");
    g_change_ret = cinder_symbol_opt("autocomplete_enter_ret");
#ifdef __linux__
    if (!g_submit_ret) { vp_log("composer: the message box's own Enter not found on this build, slash commands off"); return false; }
#endif
    MH_STATUS st = MH_CreateHook(target, (void*)&classify_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(target);
    vp_log("composer: submit hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    cinder_set_composer_at_enter(st == MH_OK);
    g_submit_in = st == MH_OK;
    if (st == MH_OK) cinder_hooks_when_out(target, [] { g_submit_in = false; cinder_set_composer_at_enter(false); });   // (queued, then not written)
    if (st == MH_OK) {
        uint8_t* ac = cinder_symbol_opt("autocomplete_enter");
#ifdef __linux__
        if (!g_change_ret) ac = nullptr;
#endif
        MH_STATUS sa = ac ? MH_CreateHook(ac, (void*)&autocomplete_hook, (void**)&g_orig_ac) : MH_ERROR_NOT_EXECUTABLE;
        if (sa == MH_OK) sa = cinder_enable_hook(ac);
        vp_log("composer: text change hook: %s", ac ? MH_StatusToString(sa) : "not found on this build");
        picker_install();
    }
    return st == MH_OK;
}
