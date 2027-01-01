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
// files: whether the message has files (1, 0), -1 when that isn't known.
int cinder_js_pre_send(const std::string& text, uint64_t channel_id, int files);   // core/js.cpp: 0 send, 1 cancelled, 2 held
void cinder_set_composer_at_enter(bool on);                                // core/js.cpp
std::string ui_inject_draft();                                             // ui/ui_inject.cpp
bool ui_inject_box_text(const void* handle, void* app, std::string* out);
bool ui_inject_pane_text(const void* pane, uint64_t cx, std::string* out);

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

// The files that wait in the message box (patcher/phxpatch.py _staged_files): a copy of the list, which Phoenix's own
// drop lets go of. pane_send asks for it right after submit_classify, with the same client and channel.
struct Files { uint64_t capacity; void* data; uint64_t size; };
using ListFiles = void* (__fastcall*)(Files* out, void* client, uint64_t channel);
using DropFiles = void (__fastcall*)(Files* list);
ListFiles g_list_files = nullptr;
DropFiles g_drop_files = nullptr;

// 1: the message has files, 0: none, -1: not known on this build.
int has_files(void* client, uint64_t channel) {
    if (!g_list_files || !g_drop_files || !client || !channel) return -1;
    SEH_TRY {
        Files list{};
        g_list_files(&list, client, channel);
        const int any = list.size != 0;
        g_drop_files(&list);
        return any;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        g_list_files = nullptr;   // not what we took it for: never again
        return -1;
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
    const int files = out && channel && (have || !len) ? has_files(client, channel) : -1;
    if (files == 1 && !len) have = true;   // a message of files alone is one too
    if (have && cinder_js_refuse_send(all, channel)) {
        static std::atomic<int> refused{0};
        if (refused.fetch_add(1) < 10) vp_log("composer: refused by a plugin (%zu bytes), kept in the box", len);
        return keep(out);
    }
    // Everything that goes to Phoenix passes the plugins' check first. Also "/..." that isn't Cinder's:
    // only Phoenix knows whether it is a command of Discord or a bot, or is sent as a message. Its text
    // goes on as it was typed (a plugin's changes are for the message request), so a command stays as it is.
    auto to_phoenix = [&]() -> void* {
        int kept = have ? cinder_js_pre_send(all, channel, files) : 0;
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

// Before it reads the text, pane_send asks autocomplete_enter (0x69a40a0, bool f(&Entity<RichTextState>,
// &Window, &App)) whether the message box still has a change of its own to make, and returns without
// sending when that is true. Not for a Cinder command: pane_send goes on to submit, where
// classify_hook runs the command and Phoenix clears the box. The text comes from the box itself
// (handle): the draft can be older than what was just typed.
using AutocompleteEnter = bool (__fastcall*)(void* handle, void* window, void* app);
AutocompleteEnter g_orig_ac = nullptr;

bool __fastcall autocomplete_hook(void* handle, void* window, void* app) {
    std::string d;
    bool live = ui_inject_box_text(handle, app, &d);
    if (!live) d = ui_inject_draft();
    size_t i = enter_start(d);
    static std::atomic<int> seen{0};
    if (i < d.size() && d[i] == '/' && seen.fetch_add(1) < 5)
        vp_log("composer: Enter on \"/...\", %zu bytes from the %s", d.size(), live ? "box" : "last chat bar");
    if (i < d.size() && d[i] == '/' && cinder_js_has_command(d)) {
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
    uint64_t row = 0;
    if (pane && lists_commands(pane, &row) && ui_inject_pane_text(pane, cx, &text)) {
        const bool chosen = !text.empty() && text == g_moved_text && row == g_moved_row;
        g_moved_text.clear();
        const size_t i = enter_start(text);
        if (!chosen && i < text.size() && text[i] == '/' && cinder_js_has_command(text)) {
            const bool ok = highlight_nothing(pane);
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 5)
                vp_log("composer: Cinder command, the command picker's row %s", ok ? "skipped" : "could not be skipped");
        }
    }
    return g_orig_enter(pane, window, cx);
}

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
    vp_log("composer: Enter in the command picker @ +%#llx: %s", (unsigned long long)(enter - cinder_exe_base()), MH_StatusToString(st));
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
    g_list_files = (ListFiles)cinder_symbol_opt("staged_files");
    g_drop_files = (DropFiles)cinder_symbol_opt("staged_files_drop");
    vp_log("composer: files at Enter: %s", g_list_files && g_drop_files ? "known" : "not found on this build");
    cinder_set_composer_at_enter(st == MH_OK);
    if (st == MH_OK) cinder_hooks_when_out(target, [] { cinder_set_composer_at_enter(false); });   // (queued, then not written)
    if (st == MH_OK) {
        uint8_t* ac = cinder_symbol_opt("autocomplete_enter");
        MH_STATUS sa = ac ? MH_CreateHook(ac, (void*)&autocomplete_hook, (void**)&g_orig_ac) : MH_ERROR_NOT_EXECUTABLE;
        if (sa == MH_OK) sa = cinder_enable_hook(ac);
        vp_log("composer: text change hook: %s", ac ? MH_StatusToString(sa) : "not found on this build");
        picker_install();
    }
    return st == MH_OK;
}
