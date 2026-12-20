// DisableCallIdle: an idle DM call is not left after a few minutes, as Vencord's no-op of web's
// CallIdleManager idleTimeout.
//
// Phoenix (2.0.101989): the call idle manager's handler (0xc4e1f70, the function naming
// "call_idle_disconnect") leaves the call only when the experiment "2026-10-camp-in-dm" answers
// 1. Its accessor (0xc796890) answers 1 for the default and bucket 0, and 0 for bucket 1 ("camp
// in DM") or when there is no config. The handler tests it with `cmp rax, 1; jne <its normal
// end>`, found by phxpatch._call_idle_check (voice_call_idle_check: the address of that cmp).
// The accessor returns two registers, so instead of a hook this changes the cmp's immediate:
// 0x7f while the plugin is on (the accessor never answers that, so the jne is always taken,
// bucket 1's outcome) and Phoenix's 01 when it is off. The manager itself is left alone, and so is
// every other reader of the experiment.
// The write is one byte (a thread in the handler sees the old or the new compare), made only when
// the 4 bytes are `cmp rax, 1` or `cmp rax, 0x7f` followed by a jne (anything else is refused and
// logged), under VirtualProtect, then the page's protection is restored and the instruction cache
// flushed. index.ts's start()/stop() set it through the setCamp helper.
// Not covered: the move to a server's AFK channel when idle (Vencord's handleIdleUpdate); where
// Phoenix does that, if it does, is not located.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <mutex>
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

constexpr const char* kPlugin = "DisableCallIdle";
constexpr uint8_t kCmpRax[3] = {0x48, 0x83, 0xf8};   // cmp rax, imm8
constexpr uint8_t kPhoenix = 0x01, kCamp = 0x7f;

uint8_t* g_check = nullptr;   // the handler's cmp; null where it was not found or checked
std::mutex g_mu;

// The check as the patcher found it, ours or Phoenix's: cmp rax, 01 or 7f, then a jne.
bool looks_right(const uint8_t* p) {
    if (memcmp(p, kCmpRax, 3) != 0 || (p[3] != kPhoenix && p[3] != kCamp)) return false;
    return p[4] == 0x75 || (p[4] == 0x0f && p[5] == 0x85);
}

// Makes the check Phoenix's (camp = false) or bucket 1's (camp = true). False when it can't.
bool set_camp(bool camp) {
    std::lock_guard<std::mutex> lock(g_mu);
    if (!g_check) return false;
    if (!looks_right(g_check)) {
        vp_log("DisableCallIdle: the call idle check is not `cmp rax, 1; jne` any more, left alone");
        return false;
    }
    uint8_t want = camp ? kCamp : kPhoenix;
    if (g_check[3] == want) return true;
    DWORD old = 0;
    if (!VirtualProtect(g_check + 3, 1, PAGE_EXECUTE_READWRITE, &old)) {
        vp_log("DisableCallIdle: the call idle check could not be made writable");
        return false;
    }
    g_check[3] = want;
    DWORD was = 0;
    VirtualProtect(g_check + 3, 1, old, &was);
    FlushInstructionCache(GetCurrentProcess(), g_check + 3, 1);
    vp_log("DisableCallIdle: idle DM calls are %s", camp ? "kept (camp in DM)" : "left as Phoenix does");
    return true;
}

nlohmann::json set_camp_helper(const nlohmann::json& args) {
    if (!args.is_array() || args.empty() || !args[0].is_boolean()) return false;
    return set_camp(args[0].get<bool>());
}

// The builds the check was compared on (phxpatch._call_idle_check, test_build_scans.py).
constexpr const char* kCheckedBuilds[] = {"phoenix-2.0.101989"};

bool checked_build(const char* build) {
    for (const char* b : kCheckedBuilds)
        if (strcmp(build, b) == 0) return true;
    return false;
}

void start() {
    {
        std::lock_guard<std::mutex> lock(g_mu);
        g_check = nullptr;   // set again below only when this build's check is found and right
    }
    const char* build = cinder_build();
    if (!checked_build(build)) { vp_log("DisableCallIdle: off, the call idle check was not compared on %s", *build ? build : "this build"); return; }
    uint8_t* check = cinder_symbol_opt("voice_call_idle_check");
    if (!check) { vp_log("DisableCallIdle: call idle check not found on this build"); return; }
    if (!looks_right(check) || check[3] != kPhoenix) {
        vp_log("DisableCallIdle: the call idle check is not Phoenix's `cmp rax, 1; jne`, off");
        return;
    }
    {
        std::lock_guard<std::mutex> lock(g_mu);
        g_check = check;
    }
    if (cinder_plugin_enabled(kPlugin, false)) set_camp(true);
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only acts on the builds
// in kCheckedBuilds. The helper only uses what start() found (nothing elsewhere).
static NativePatch reg{"DisableCallIdle", start, true};
static NativeHelper camp{"DisableCallIdle", "setCamp", set_camp_helper, true};
