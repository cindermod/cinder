// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// SecretRingToneEnabler: the incoming call ring is always one of the two secret ones, as Vencord's
// patch of web's `500 !== random(1, 1000)`, and with onlySnow always Snow Halation.
//
// Phoenix (2.0.101989) picks the ring in 0x9b7cd40. For the default sounds (Halloween and winter
// have their own ring, chosen before this) it rolls a random number, and one in 1000 is secret: a
// jae goes to the plain ring otherwise, and one more random bit is kept in rax (0 beat, 1 << 32 snow),
// after which rax >> 32 gives the name's length (17 + 9 * bit) and rax == 0 its pointer. Found by
// phxpatch._ringtone_secret_roll (ringtone_secret_roll: the address of that jae). While the plugin
// is on, two bytes differ:
//   jae's rel8 4c -> 00   it goes to the next instruction: always secret
//   21 -> 89 (onlySnow)   mov rax, rcx: exactly 1 << 32, so snow with its length of 26
// 2.0.102180 has the same roll with a near jae (0f 83 a3 00 00 00), whose distance's first byte is the one that
// changes. Canary 2.0.102318 has the first one again, 2 bytes nearer; Linux (Stable 2.0.102204) has the first. They are told apart by their bytes (kRolls).
// Either alone is a valid path, so a thread in there between the two writes is fine.
// The writes are made only when all of the roll's bytes are Phoenix's or ours (anything else is refused and
// logged), under one VirtualProtect, then the protection is given back and the instruction cache
// flushed. If giving it back fails, the original is kept and given back before any later change.
// While that keeps failing the page is still writable, so stop() can put Phoenix's bytes back, but
// nothing else is changed. Either failure is logged and makes setRing answer false.
// Nothing is saved or sent. Phoenix keeps its pick (0x9910448) until it restarts.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <mutex>
#include "core/features.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/compared_builds.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

constexpr const char* kPlugin = "SecretRingToneEnabler";
struct Roll {
    uint8_t bytes[19];
    size_t size, roll, pick;                                    // roll, pick: the bytes that change
    size_t span() const { return pick - roll + 1; }             // what is made writable: from roll to pick
};
constexpr Roll kRolls[] = {
    {{0x73, 0x4c, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8}, 15, 1, 13},                    // 2.0.101989
    {{0x0f, 0x83, 0xa3, 0, 0, 0, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8}, 19, 2, 17},     // 2.0.102180
    {{0x73, 0x4a, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8}, 15, 1, 13},                    // canary 2.0.102318
};
constexpr uint8_t kAlways = 0x00, kSnow = 0x89;

uint8_t* g_roll = nullptr;   // the jae; null where it was not found or checked
const Roll* g_is = nullptr;  // which of kRolls it is, set with g_roll
std::mutex g_mu;
// The page's own protection, while it still has to be given back (a VirtualProtect that failed).
bool g_restore_pending = false;
DWORD g_saved_prot = 0;

// Gives the page its saved protection back if an earlier change could not. Under g_mu.
bool restore_pending() {
    if (!g_restore_pending) return true;
    DWORD was = 0;
    if (!VirtualProtect(g_roll + g_is->roll, g_is->span(), g_saved_prot, &was)) return false;
    g_restore_pending = false;
    vp_log("SecretRingToneEnabler: the ring's page has its protection back");
    return true;
}

// Phoenix's bytes, each of the two that change its own or ours.
bool looks_right(const uint8_t* p) {
    for (size_t i = 0; i < g_is->size; i++)
        if (p[i] != g_is->bytes[i] && !(i == g_is->roll && p[i] == kAlways) && !(i == g_is->pick && p[i] == kSnow)) return false;
    return true;
}

// Whether the bytes can be written as their page is now.
bool writable() {
    MEMORY_BASIC_INFORMATION mbi{};
    for (size_t at : {g_is->roll, g_is->pick}) {
        if (!VirtualQuery(g_roll + at, &mbi, sizeof mbi)) return false;
        if (mbi.Protect != PAGE_EXECUTE_READWRITE && mbi.Protect != PAGE_EXECUTE_WRITECOPY) return false;
    }
    return true;
}

bool write(uint8_t roll, uint8_t pick) {
    g_roll[g_is->roll] = roll;
    g_roll[g_is->pick] = pick;
    if (FlushInstructionCache(GetCurrentProcess(), g_roll + g_is->roll, g_is->span())) return true;
    vp_log("SecretRingToneEnabler: the instruction cache could not be flushed after the change");
    return false;
}

// Makes the ring secret (and only snow), or Phoenix's own. False when it can't.
bool set_ring(bool secret, bool only_snow) {
    std::lock_guard<std::mutex> lock(g_mu);
    if (!g_roll) return false;
    if (!looks_right(g_roll)) {
        vp_log("SecretRingToneEnabler: the ring's roll is not as Phoenix has it any more, left alone");
        return false;
    }
    const uint8_t roll = secret ? kAlways : g_is->bytes[g_is->roll];
    const uint8_t pick = secret && only_snow ? kSnow : g_is->bytes[g_is->pick];
    const bool same = g_roll[g_is->roll] == roll && g_roll[g_is->pick] == pick;
    // Protection first: making the page writable again now would save the writable protection as
    // the one to give back.
    if (!restore_pending()) {
        // Turning off must not leave our bytes in: the page is still writable from the change that
        // could not be finished. Its protection stays saved, to give back later.
        if (!secret && !same && writable()) {
            write(roll, pick);
            vp_log("SecretRingToneEnabler: the ring is Phoenix's own, but the page still has not got its protection (0x%lx) back",
                   (unsigned long)g_saved_prot);
            return false;
        }
        vp_log("SecretRingToneEnabler: the ring's page still has not got its protection (0x%lx) back, not changed",
               (unsigned long)g_saved_prot);
        return false;
    }
    if (same) return true;
    DWORD old = 0;
    if (!VirtualProtect(g_roll + g_is->roll, g_is->span(), PAGE_EXECUTE_READWRITE, &old)) {
        vp_log("SecretRingToneEnabler: the ring's roll could not be made writable");
        return false;
    }
    bool ok = write(roll, pick);
    vp_log("SecretRingToneEnabler: the ring is %s", !secret ? "Phoenix's own" : only_snow ? "always Snow Halation" : "always a secret one");
    DWORD was = 0;
    if (!VirtualProtect(g_roll + g_is->roll, g_is->span(), old, &was)) {
        g_saved_prot = old;
        g_restore_pending = true;
        vp_log("SecretRingToneEnabler: the ring's page could not get its protection (0x%lx) back, will retry", (unsigned long)old);
        ok = false;
    }
    return ok;
}

nlohmann::json set_ring_helper(const nlohmann::json& args) {
    if (!args.is_array() || args.size() != 2 || !args[0].is_boolean() || !args[1].is_boolean()) return false;
    return set_ring(args[0].get<bool>(), args[1].get<bool>());
}

void start() {
    {
        std::lock_guard<std::mutex> lock(g_mu);
        // A protection still to give back belongs to the roll found before: try it, then forget it.
        if (g_roll && !restore_pending())
            vp_log("SecretRingToneEnabler: the old ring's page could not get its protection back");
        g_restore_pending = false;
        g_roll = nullptr;   // set again below only when this build's roll is found and right
    }
    const char* build = cinder_build();
    if (!cinder_build_compared_on_linux_too()) { vp_log("SecretRingToneEnabler: off, the ring's roll was not compared on %s", *build ? build : "this build"); return; }
    uint8_t* roll = cinder_symbol_opt("ringtone_secret_roll");
    if (!roll) { vp_log("SecretRingToneEnabler: the ring's roll was not found on this build"); return; }
    const Roll* is = nullptr;
    for (const Roll& r : kRolls)
        if (!is && memcmp(roll, r.bytes, r.size) == 0) is = &r;
    if (!is) {
        vp_log("SecretRingToneEnabler: the ring's roll is not Phoenix's, off");
        return;
    }
    {
        std::lock_guard<std::mutex> lock(g_mu);
        g_roll = roll;
        g_is = is;
    }
    cinder_feature_says(true);   // no hook: the code is changed while the plugin is on
    if (!cinder_plugin_enabled(kPlugin, false)) return;
    nlohmann::json snow = cinder_setting(kPlugin, "onlySnow");
    set_ring(true, snow.is_boolean() && snow.get<bool>());
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only acts on the builds
// in core/compared_builds.h. The helper only uses what start() found (nothing elsewhere).
static NativePatch reg{"SecretRingToneEnabler", start, true};
static NativeHelper ring{"SecretRingToneEnabler", "setRing", set_ring_helper, true};
