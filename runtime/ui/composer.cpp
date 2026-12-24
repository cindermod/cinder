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
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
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
std::string ui_inject_draft();                                             // ui/ui_inject.cpp
bool ui_inject_box_text(const void* handle, void* app, std::string* out);

namespace {

constexpr uint64_t kOutcomeNothing = 4;   // nothing to send: Phoenix clears the box
constexpr uint64_t kOutcomeKeep = 3;      // nothing, the box left as it is
constexpr size_t kOutcomeSize = 0x48;

// It takes 5 arguments; a6 and a7 are passed on in case a new Discord adds some.
using Classify = void* (__fastcall*)(void* out, void* client, uint64_t channel, const char* text, size_t len, uint64_t a6, uint64_t a7);
Classify g_orig = nullptr;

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
    if (!have || i >= all.size() || all[i] != '/') return to_phoenix();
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

// While Phoenix's "/" command picker is open, Enter goes to it first: pane_send calls
// autocomplete_enter (0x69a40a0, bool f(&Entity<RichTextState>, &Window, &App)) and returns without
// sending when that is true, so "/artist" became the picker's highlighted "/gif". When the message
// box holds a Cinder command, the picker is skipped (false): pane_send goes on to submit, where
// classify_hook runs the command and Phoenix clears the box (and closes the picker). The text comes
// from the box itself (handle): the draft can be older than what was just typed, and then "/preview"
// became the picker's bot command.
using AutocompleteEnter = bool (__fastcall*)(void* handle, void* window, void* app);
AutocompleteEnter g_orig_ac = nullptr;

bool __fastcall autocomplete_hook(void* handle, void* window, void* app) {
    std::string d;
    bool live = ui_inject_box_text(handle, app, &d);
    if (!live) d = ui_inject_draft();
    size_t i = enter_start(d);
    static std::atomic<int> seen{0};
    if (i < d.size() && d[i] == '/' && seen.fetch_add(1) < 5)
        vp_log("composer: Enter with the command picker open, %zu bytes from the %s", d.size(), live ? "box" : "last chat bar");
    if (i < d.size() && d[i] == '/' && cinder_js_has_command(d)) {
        static std::atomic<int> logged{0};
        if (logged.fetch_add(1) < 5) vp_log("composer: Cinder command, Phoenix's command picker skipped");
        return false;
    }
    return g_orig_ac(handle, window, app);
}

}  // namespace

bool composer_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* target = cinder_symbol_opt("submit_classify");
    if (!target) { vp_log("composer: submit_classify not found on this build, slash commands off"); return false; }
    MH_STATUS st = MH_CreateHook(target, (void*)&classify_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(target);
    vp_log("composer: submit hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    cinder_set_composer_at_enter(st == MH_OK);
    if (st == MH_OK) cinder_hooks_when_out(target, [] { cinder_set_composer_at_enter(false); });   // (queued, then not written)
    if (st == MH_OK) {
        uint8_t* ac = cinder_symbol_opt("autocomplete_enter");
        MH_STATUS sa = ac ? MH_CreateHook(ac, (void*)&autocomplete_hook, (void**)&g_orig_ac) : MH_ERROR_NOT_EXECUTABLE;
        if (sa == MH_OK) sa = cinder_enable_hook(ac);
        vp_log("composer: command picker hook: %s", ac ? MH_StatusToString(sa) : "not found on this build");
    }
    return st == MH_OK;
}
