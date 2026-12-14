// Cinder's slash commands (@api/Commands) from Phoenix's message box. See docs/composer-submit-research.md.
//
// Enter in the composer reaches submit_classify (0xf1349a4 on 2.0.101321):
//   SubmitOutcome* f(SubmitOutcome* out /*0x48 B*/, void* client, u64 channel_id, const char* text, size_t len)
// which asks the client core what the text is (a message, an application command, nothing...).
// Text starting with "/" that names a Cinder command is handed to JS instead, and the outcome is
// Phoenix's own "nothing to send" (tag 4): Phoenix then clears the message box, draft and reply bar.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_run_command(const std::string& text, uint64_t channel_id);   // core/js.cpp

namespace {

constexpr uintptr_t kClassifyRva = 0xf1349a4;
const uint8_t kClassifyHead[16] = {0x41, 0x57, 0x41, 0x56, 0x41, 0x54, 0x56, 0x57, 0x53, 0x48, 0x83, 0xec, 0x58, 0x4c, 0x89, 0xce};
constexpr uint64_t kOutcomeNothing = 4;
constexpr size_t kOutcomeSize = 0x48;

using Classify = void* (__fastcall*)(void* out, void* client, uint64_t channel, const char* text, size_t len);
Classify g_orig = nullptr;

bool read_text(const char* t, size_t n, std::string* out) {
    __try {
        out->assign(t, n);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void* __fastcall classify_hook(void* out, void* client, uint64_t channel, const char* text, size_t len) {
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

}  // namespace

bool composer_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* target = cinder_symbol_opt("submit_classify");
    if (!target && memcmp(exe + kClassifyRva, kClassifyHead, 16) == 0) target = exe + kClassifyRva;
    if (!target) { vp_log("composer: submit_classify not found on this build, slash commands off"); return false; }
    MH_STATUS st = MH_CreateHook(target, (void*)&classify_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("composer: submit hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}
