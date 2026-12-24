// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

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
// flushed. If giving the protection back fails, the original is kept and given back before any
// later change (setCamp, start(), stop()). While that keeps failing the page is still writable, so
// stop() can put Phoenix's byte back, but nothing else is changed. Either failure is logged and
// makes setCamp answer false. index.ts's start()/stop() set it through the setCamp helper.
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
// The page's own protection, while it still has to be given back (a VirtualProtect that failed).
bool g_restore_pending = false;
DWORD g_saved_prot = 0;

// Gives the page its saved protection back if an earlier change could not. Under g_mu.
bool restore_pending() {
    if (!g_restore_pending) return true;
    DWORD was = 0;
    if (!VirtualProtect(g_check + 3, 1, g_saved_prot, &was)) return false;
    g_restore_pending = false;
    vp_log("DisableCallIdle: the call idle check's page has its protection back");
    return true;
}

// The check as the patcher found it, ours or Phoenix's: cmp rax, 01 or 7f, then a jne.
bool looks_right(const uint8_t* p) {
    if (memcmp(p, kCmpRax, 3) != 0 || (p[3] != kPhoenix && p[3] != kCamp)) return false;
    return p[4] == 0x75 || (p[4] == 0x0f && p[5] == 0x85);
}

// Whether the check's byte can be written as its page is now.
bool writable() {
    MEMORY_BASIC_INFORMATION mbi{};
    if (!VirtualQuery(g_check + 3, &mbi, sizeof mbi)) return false;
    return mbi.Protect == PAGE_EXECUTE_READWRITE || mbi.Protect == PAGE_EXECUTE_WRITECOPY;
}

bool flush() {
    if (FlushInstructionCache(GetCurrentProcess(), g_check + 3, 1)) return true;
    vp_log("DisableCallIdle: the instruction cache could not be flushed after the change");
    return false;
}

// Makes the check Phoenix's (camp = false) or bucket 1's (camp = true). False when it can't.
bool set_camp(bool camp) {
    std::lock_guard<std::mutex> lock(g_mu);
    if (!g_check) return false;
    if (!looks_right(g_check)) {
        vp_log("DisableCallIdle: the call idle check is not `cmp rax, 1; jne` any more, left alone");
        return false;
    }
    // Protection first: making the page writable again now would save the writable protection as
    // the one to give back.
    if (!restore_pending()) {
        // Turning off must not leave our byte in: the page is still writable from the change that
        // could not be finished. Its protection stays saved, to give back later.
        if (!camp && g_check[3] == kCamp && writable()) {
            g_check[3] = kPhoenix;
            flush();
            vp_log("DisableCallIdle: idle DM calls are left as Phoenix does, but the page still has not got its protection (0x%lx) back",
                   (unsigned long)g_saved_prot);
            return false;
        }
        vp_log("DisableCallIdle: the call idle check's page still has not got its protection (0x%lx) back, not changed",
               (unsigned long)g_saved_prot);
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
    vp_log("DisableCallIdle: idle DM calls are %s", camp ? "kept (camp in DM)" : "left as Phoenix does");
    bool ok = true;
    DWORD was = 0;
    if (!VirtualProtect(g_check + 3, 1, old, &was)) {
        g_saved_prot = old;
        g_restore_pending = true;
        vp_log("DisableCallIdle: the call idle check's page could not get its protection (0x%lx) back, will retry",
               (unsigned long)old);
        ok = false;
    }
    if (!flush()) ok = false;
    return ok;
}

nlohmann::json set_camp_helper(const nlohmann::json& args) {
    if (!args.is_array() || args.empty() || !args[0].is_boolean()) return false;
    return set_camp(args[0].get<bool>());
}

// The builds the check was compared on (phxpatch._call_idle_check, test_build_scans.py). On Linux the
// scanner checks on each build that what leaves the call is what the jne skips.
constexpr const char* kCheckedBuilds[] = {"phoenix-2.0.101989"};

bool checked_build(const char* build) {
    if (cinder_build_is_scanned(build)) return true;
    for (const char* b : kCheckedBuilds)
        if (strcmp(build, b) == 0) return true;
    return false;
}

bool start() {
    {
        std::lock_guard<std::mutex> lock(g_mu);
        // A protection still to give back belongs to the check found before: try it, then forget it.
        if (g_check && !restore_pending())
            vp_log("DisableCallIdle: the old call idle check's page could not get its protection back");
        g_restore_pending = false;
        g_check = nullptr;   // set again below only when this build's check is found and right
    }
    const char* build = cinder_build();
    if (!checked_build(build)) { vp_log("DisableCallIdle: off, the call idle check was not compared on %s", *build ? build : "this build"); return false; }
    uint8_t* check = cinder_symbol_opt("voice_call_idle_check");
    if (!check) { vp_log("DisableCallIdle: call idle check not found on this build"); return false; }
    if (!looks_right(check) || check[3] != kPhoenix) {
        vp_log("DisableCallIdle: the call idle check is not Phoenix's `cmp rax, 1; jne`, off");
        return false;
    }
    {
        std::lock_guard<std::mutex> lock(g_mu);
        g_check = check;
    }
    if (cinder_plugin_enabled(kPlugin, false)) set_camp(true);
    return true;
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only acts on the builds
// checked_build() knows. The helper only uses what start() found (nothing elsewhere).
static NativePatch reg{"DisableCallIdle", start, true};
static NativeHelper camp{"DisableCallIdle", "setCamp", set_camp_helper, true};
