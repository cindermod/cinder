#pragma once
// Experiment overrides, the part with no Phoenix in it (core/experiments.cpp hooks the evaluator
// with it; test/experiment_override_test.cpp runs it): which experiments may be forced, by which
// plugin, and the per-definition cache the hook keeps so its 241 call sites don't compare names.
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstring>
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

// The exe's read-only parts, from its headers: a definition there can't change or go away, so its
// address always means the same name. Anything else (writable .data, the heap, a header that doesn't
// parse) is never cached. Windows: the PE sections without IMAGE_SCN_MEM_WRITE. Linux: the ELF
// segments without write access, and the part the loader makes read-only once its pointers are filled
// in (PT_GNU_RELRO, .data.rel.ro: where the definitions are).
class ReadOnly {
public:
    // image: the module's base as loaded (sections at their virtual addresses).
    static ReadOnly of(const uint8_t* image) {
        if (image && std::memcmp(image, "\x7f" "ELF", 4) == 0) return of_elf(image);
        ReadOnly ro;
        if (!image || image[0] != 'M' || image[1] != 'Z') return ro;
        uint32_t pe = 0;
        std::memcpy(&pe, image + 0x3c, 4);
        if (pe < 0x40 || pe > 0x1000 || std::memcmp(image + pe, "PE\0\0", 4) != 0) return ro;
        uint16_t count = 0, opt = 0;
        std::memcpy(&count, image + pe + 6, 2);
        std::memcpy(&opt, image + pe + 20, 2);
        if (count > 96) return ro;
        const uint8_t* sec = image + pe + 24 + opt;
        for (uint16_t i = 0; i < count && ro.n_ < kMax; i++, sec += 40) {
            uint32_t vsize = 0, va = 0, raw = 0, ch = 0;
            std::memcpy(&vsize, sec + 8, 4);
            std::memcpy(&va, sec + 12, 4);
            std::memcpy(&raw, sec + 16, 4);
            std::memcpy(&ch, sec + 36, 4);
            if ((ch & 0x80000000u) || !(ch & 0x40000000u)) continue;   // writable, or not readable
            uint32_t size = vsize ? vsize : raw;
            if (!size) continue;
            ro.r_[ro.n_++] = {uintptr_t(image) + va, uintptr_t(image) + va + size};
        }
        return ro;
    }
    bool contains(const void* p, size_t len) const {
        uintptr_t a = uintptr_t(p);
        for (size_t i = 0; i < n_; i++)
            if (a >= r_[i].lo && a <= r_[i].hi && len <= r_[i].hi - a) return true;
        return false;
    }
    size_t size() const { return n_; }
private:
    static ReadOnly of_elf(const uint8_t* image) {
        ReadOnly ro;
        if (image[4] != 2 || image[5] != 1) return ro;   // 64-bit, little-endian
        uint64_t at = 0;
        uint16_t each = 0, count = 0;
        std::memcpy(&at, image + 0x20, 8);
        std::memcpy(&each, image + 0x36, 2);
        std::memcpy(&count, image + 0x38, 2);
        if (each != 0x38 || count > 64 || at < 0x40 || at > 0x1000 - uint64_t(each) * count) return ro;
        for (uint16_t i = 0; i < count && ro.n_ < kMax; i++) {
            const uint8_t* ph = image + at + size_t(each) * i;
            uint32_t type = 0, flags = 0;
            uint64_t va = 0, size = 0;
            std::memcpy(&type, ph, 4);
            std::memcpy(&flags, ph + 4, 4);
            std::memcpy(&va, ph + 0x10, 8);
            std::memcpy(&size, ph + 0x28, 8);
            constexpr uint32_t kLoad = 1, kRelro = 0x6474e552, kWrite = 2, kRead = 4;
            // the loader protects whole pages: what is left of the last one stays writable
            if (type == kRelro) size = ((va + size) & ~uint64_t(0xfff)) > va ? ((va + size) & ~uint64_t(0xfff)) - va : 0;
            else if (type != kLoad || (flags & kWrite) || !(flags & kRead)) continue;
            if (!size) continue;
            ro.r_[ro.n_++] = {uintptr_t(image) + va, uintptr_t(image) + va + size};
        }
        return ro;
    }
    static constexpr size_t kMax = 16;
    struct Range { uintptr_t lo, hi; } r_[kMax]{};
    size_t n_ = 0;
};

// Which listed plugins are on (bit i for kOverrides[i]), as one snapshot: refreshed at most once
// per interval, by one thread at a time (read() may take the settings lock or look at the file);
// every other evaluation only loads it. A plugin turned on or off shows within the interval.
class PluginsOn {
public:
    static constexpr uint64_t kIntervalMs = 500;
    template <class NowMs, class Read>
    uint32_t get(NowMs now_ms, Read read) {
        uint64_t t = now_ms();
        if (t >= next_.load(std::memory_order_acquire)) {
            bool idle = false;
            if (refreshing_.compare_exchange_strong(idle, true, std::memory_order_acq_rel)) {
                // The clock again: this thread may have read it before another refreshed.
                uint64_t t2 = now_ms();
                if (t2 >= next_.load(std::memory_order_acquire)) {
                    bits_.store(read(), std::memory_order_release);
                    next_.store(t2 + kIntervalMs, std::memory_order_release);
                }
                refreshing_.store(false, std::memory_order_release);
            }
        }
        return bits_.load(std::memory_order_acquire);
    }
private:
    std::atomic<uint64_t> next_{0};
    std::atomic<bool> refreshing_{false};
    std::atomic<uint32_t> bits_{0};
};

// Definition -> override index (or -1), for definitions in the exe's read-only sections (see
// ReadOnly: an address there always means the same definition; others are compared by name).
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
//   is_static(def): whether def can be cached (ReadOnly::contains); on(i): whether kOverrides[i]'s
//   plugin is on.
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
