#pragma once
// Experiment overrides, the part with no Phoenix in it (core/experiments.cpp hooks the evaluator
// with it; test/experiment_override_test.cpp runs it): which experiments may be forced, by which
// plugin, and the per-definition cache the hook keeps so its 241 call sites don't compare names.
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <string_view>

namespace expov {

// What a plugin may force: exact experiment ids, compiled in (no JS or settings API to force
// another), each forced to `value` while `plugin` is on. patcher/phxpatch.py's
// EXPERIMENT_OVERRIDES is the same list (the finder checks each is read through the evaluator).
struct Override { const char* name; const char* plugin; bool value; };
inline constexpr Override kOverrides[] = {
    {"2026-11-media-picture-in-picture", "PictureInPicture", true},   // Phoenix's floating media player
};
inline constexpr size_t kOverrideCount = sizeof kOverrides / sizeof kOverrides[0];

// Never forced, whatever the list says: anything about who may use Phoenix or get a feature
// rolled out (the app-access gate, rollouts, eligibility). Case-insensitive substrings.
inline bool denied(std::string_view name) {
    constexpr std::string_view bad[] = {"access", "rollout", "eligib", "phoenix"};
    for (std::string_view b : bad)
        for (size_t i = 0; i + b.size() <= name.size(); i++) {
            size_t j = 0;
            for (; j < b.size(); j++) {
                char c = name[i + j];
                if (c >= 'A' && c <= 'Z') c = char(c + 32);
                if (c != b[j]) break;
            }
            if (j == b.size()) return true;
        }
    return false;
}

// The override for a definition's name in `list`: its index, or -1. A denied name is never found,
// even if a list has it.
template <size_t N>
int override_in(const Override (&list)[N], std::string_view name) {
    if (denied(name)) return -1;
    for (size_t i = 0; i < N; i++)
        if (name == list[i].name) return int(i);
    return -1;
}
inline int override_for(std::string_view name) { return override_in(kOverrides, name); }

// Definition -> override index (or -1), for definitions that are statics of the exe (never freed,
// so an address always means the same definition; a heap one is compared by name every time).
// Lock-free: each slot is one 64-bit word, the address with the answer in its top byte.
class Cache {
public:
    static constexpr int kUnknown = -2;
    int get(const void* def) const {
        uint64_t key = uint64_t(uintptr_t(def));
        for (size_t n = 0, i = start(key); n < kProbe; n++, i = (i + 1) % kSlots) {
            uint64_t v = slots_[i].load(std::memory_order_acquire);
            if (v == 0) return kUnknown;
            if ((v & kAddr) == key) return int(v >> 56) - 2;
        }
        return kUnknown;
    }
    void put(const void* def, int idx) {
        uint64_t key = uint64_t(uintptr_t(def));
        if ((key & ~kAddr) || idx < -1 || idx > 253) return;   // not a user-space address, or no room
        uint64_t v = key | (uint64_t(idx + 2) << 56);
        for (size_t n = 0, i = start(key); n < kProbe; n++, i = (i + 1) % kSlots) {
            uint64_t cur = slots_[i].load(std::memory_order_acquire);
            // (threads racing on the same miss may each put it: a few slots, the same answer)
            if (cur == 0 && slots_[i].compare_exchange_strong(cur, v, std::memory_order_acq_rel)) return;
        }
    }
private:
    static constexpr size_t kSlots = 2048, kProbe = 16;
    static constexpr uint64_t kAddr = (uint64_t(1) << 56) - 1;
    static size_t start(uint64_t key) { return size_t(((key >> 3) * 0x9E3779B97F4A7C15ull) >> 53) % kSlots; }
    std::atomic<uint64_t> slots_[kSlots]{};
};

// The answer for one evaluation: the forced value (0/1), or -1 to keep Phoenix's.
//   name_of(def) -> string_view: the definition's name, read only on a cache miss;
//   is_static(def): whether def is in the exe image; on(i): whether kOverrides[i]'s plugin is on.
template <class NameOf, class IsStatic, class On>
int forced(Cache& cache, const void* def, NameOf name_of, IsStatic is_static, On on) {
    bool st = is_static(def);
    int idx = st ? cache.get(def) : Cache::kUnknown;
    if (idx == Cache::kUnknown) {
        idx = override_for(name_of(def));
        if (st) cache.put(def, idx);
    }
    if (idx < 0 || !on(size_t(idx))) return -1;
    return kOverrides[idx].value ? 1 : 0;
}

}  // namespace expov
