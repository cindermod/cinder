// Cinder's slash commands (@api/Commands) from Phoenix's message box. See docs/composer-submit-research.md.
//
// Enter in the composer reaches submit_classify (0xf1349a4 on 2.0.101321):
//   SubmitOutcome* f(SubmitOutcome* out /*0x48 B*/, void* client, u64 channel_id, const char* text, size_t len)
// which asks the client core what the text is (a message, an application command, nothing...).
// Text starting with "/" that names a Cinder command is handed to JS instead, and the outcome is
// Phoenix's own "nothing to send" (tag 4): Phoenix then clears the message box, draft and reply bar.
// Before that, any text a plugin refuses (refuseSend: ShowHiddenChannels' hidden channels) gets the
// same outcome.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/symbols.h"

#include "core/log.h"
bool cinder_js_run_command(const std::string& text, uint64_t channel_id);   // core/js.cpp
bool cinder_js_has_command(const std::string& text);                       // core/js.cpp
bool cinder_js_refuse_send(const std::string& text, uint64_t channel_id);  // core/js.cpp
std::string ui_inject_draft();                                             // ui/ui_inject.cpp
bool ui_inject_box_text(const void* handle, void* app, std::string* out);

namespace {

constexpr uint64_t kOutcomeNothing = 4;
constexpr size_t kOutcomeSize = 0x48;

using Classify = void* (__fastcall*)(void* out, void* client, uint64_t channel, const char* text, size_t len);
Classify g_orig = nullptr;

bool read_text(const char* t, size_t n, std::string* out) {
    SEH_TRY {
        out->assign(t, n);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void* __fastcall classify_hook(void* out, void* client, uint64_t channel, const char* text, size_t len) {
    if (out && text && channel && len > 0 && len <= 4000) {
        std::string all;
        if (read_text(text, len, &all) && cinder_js_refuse_send(all, channel)) {
            static std::atomic<int> refused{0};
            if (refused.fetch_add(1) < 10) vp_log("composer: refused by a plugin (%zu bytes)", len);
            memset(out, 0, kOutcomeSize);
            *(uint64_t*)out = kOutcomeNothing;
            return out;
        }
    }
    // Only "/..." of a sane length is ours to look at; everything else goes straight through.
    size_t i = 0;
    while (text && i < len && i < 16 && (text[i] == ' ' || text[i] == '\n' || text[i] == '\t')) i++;
    if (!out || !text || !channel || len == 0 || len > 4000 || i >= len || text[i] != '/')
        return g_orig(out, client, channel, text, len);
    std::string s;
    if (!read_text(text, len, &s)) return g_orig(out, client, channel, text, len);
    bool ran = cinder_js_run_command(s, channel);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 10) vp_log("composer: \"/...\" (%zu bytes) -> %s", len, ran ? "Cinder command" : "Phoenix");
    if (!ran) return g_orig(out, client, channel, text, len);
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
    size_t i = d.find_first_not_of(" \t\r\n");
    static std::atomic<int> seen{0};
    if (i != std::string::npos && d[i] == '/' && seen.fetch_add(1) < 5)
        vp_log("composer: Enter with the command picker open, %zu bytes from the %s", d.size(), live ? "box" : "last chat bar");
    if (i != std::string::npos && d[i] == '/' && cinder_js_has_command(d)) {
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
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("composer: submit hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    if (st == MH_OK) {
        uint8_t* ac = cinder_symbol_opt("autocomplete_enter");
        MH_STATUS sa = ac ? MH_CreateHook(ac, (void*)&autocomplete_hook, (void**)&g_orig_ac) : MH_ERROR_NOT_EXECUTABLE;
        if (sa == MH_OK) sa = MH_EnableHook(ac);
        vp_log("composer: command picker hook: %s", ac ? MH_StatusToString(sa) : "not found on this build");
    }
    return st == MH_OK;
}
