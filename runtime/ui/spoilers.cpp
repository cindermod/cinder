// Spoilers in message text that plugins opened, for __native.revealSpoilers(ids) (core/js.cpp):
// RevealAllSpoilers.
//
// Phoenix (2.0.101989) keeps the spoilers you opened in a set of {u64 message id, u16 index in the
// message}. Everything that wants to know goes through one lookup, spoiler_is_open (0xa007393,
// found by phxpatch._spoiler_is_open), bool f(const Set*, const Key*): the text (0xa0a527f) and the
// chat list's own checks, so a row is laid out and drawn again when the answer changed. The hook
// also answers yes for the messages a plugin opened. Phoenix's set is not touched.
//
// Linux (0x13eb21d2 on 2.0.101989) has the same five askers. There scanner/src/finders/spoilers.rs compares the whole
// lookup, each asker's key and who asks, on the Discord that runs, so no list of builds is needed.
//
// It runs many times while Phoenix draws, so it takes no lock and never asks JS: the ids are in a
// table of atomics. While the list is replaced a lookup may still see the old one or miss an id;
// the redraw that follows asks again.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <vector>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/compared_builds.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

struct Key { uint64_t message; uint16_t index; };
using IsOpen = uint8_t(__fastcall*)(const void* set, const Key* key);
IsOpen g_orig = nullptr;
bool g_on = false;

constexpr size_t kMax = 1000, kSlots = 2048;   // never more than half full, so a search ends soon
std::atomic<uint64_t> g_ids[kSlots];           // open addressing, 0 = free
std::atomic<bool> g_any{false};
std::mutex g_write;

size_t slot_of(uint64_t id) { return (size_t)((id * 0x9E3779B97F4A7C15ull) >> 53); }

bool revealed(uint64_t id) {
    if (!id || !g_any.load(std::memory_order_acquire)) return false;
    for (size_t i = slot_of(id), n = 0; n < kSlots; i = (i + 1) % kSlots, n++) {
        uint64_t v = g_ids[i].load(std::memory_order_relaxed);
        if (v == id) return true;
        if (!v) return false;
    }
    return false;
}

uint8_t __fastcall is_open_hook(const void* set, const Key* key) {
    uint8_t open = g_orig(set, key);
    return open ? open : revealed(key->message);
}

// Whether it still is that lookup: its start, and the compare of an entry with the key (u64, then u16).
bool looks_up_spoilers(const uint8_t* fn) {
#ifdef __linux__
    static const uint8_t start[] = {0x48, 0x83, 0x7f, 0x18, 0x00, 0x0f, 0x84, 0xa6, 0x00, 0x00, 0x00, 0x41, 0x56, 0x53, 0x50, 0x48, 0x89, 0xf3};
    static const uint8_t compare[] = {0x49, 0x3b, 0x7b, 0xf0, 0x75, 0x09, 0xb1, 0x01, 0x66, 0x45, 0x3b, 0x43, 0xf8, 0x74, 0x2c};
    constexpr size_t kCompare = 0x7c;
#else
    static const uint8_t start[] = {0x56, 0x57, 0x48, 0x83, 0xec, 0x28, 0x48, 0x83, 0x79, 0x18, 0x00, 0x0f, 0x84, 0x9b, 0x00, 0x00, 0x00};
    static const uint8_t compare[] = {0x4c, 0x3b, 0x4f, 0xf0, 0x75, 0x09, 0xb1, 0x01, 0x66, 0x44, 0x3b, 0x57, 0xf8, 0x74, 0x25};
    constexpr size_t kCompare = 0x7a;
#endif
    SEH_TRY {
        return memcmp(fn, start, sizeof start) == 0 && memcmp(fn + kCompare, compare, sizeof compare) == 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

}  // namespace

// The messages whose spoilers are open, instead of the ones before; the last 1000 count. False when
// this build can't.
bool spoilers_reveal(const std::vector<uint64_t>& ids) {
    if (!g_on) return false;
    std::vector<uint64_t> table(kSlots, 0);
    bool any = false;
    for (size_t k = ids.size() > kMax ? ids.size() - kMax : 0; k < ids.size(); k++) {
        if (!ids[k]) continue;
        size_t i = slot_of(ids[k]);
        while (table[i] && table[i] != ids[k]) i = (i + 1) % kSlots;
        table[i] = ids[k];
        any = true;
    }
    std::lock_guard<std::mutex> lk(g_write);
    for (size_t i = 0; i < kSlots; i++) g_ids[i].store(table[i], std::memory_order_relaxed);
    g_any.store(any, std::memory_order_release);
    return true;
}

bool spoilers_install() {
#ifndef __linux__
    const char* build = cinder_build();
    if (!cinder_build_compared()) { vp_log("spoilers: off, not compared on %s", *build ? build : "this build"); return false; }
#endif
    uint8_t* fn = cinder_symbol_opt("spoiler_is_open");
    if (!fn) { vp_log("spoilers: lookup not found on this build"); return false; }
    if (!looks_up_spoilers(fn)) { vp_log("spoilers: off, the lookup is not the known one"); return false; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&is_open_hook, (void**)&g_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = cinder_enable_hook(fn);
    if (st != MH_OK && made) MH_RemoveHook(fn);
    vp_log("spoilers: hook %s", MH_StatusToString(st));
    if (st == MH_OK) cinder_hooks_when_out(fn, [] { g_on = false; });   // queued at start, and not in after all
    return g_on = st == MH_OK;
}
