#pragma once
// The key combinations plugins asked for (__native.keyWant): core/links.cpp on Windows and
// platform/linux/keys.cpp match each key press in Phoenix's window against them, and only a match goes
// to JS. A combination is a Win32 virtual key and the modifiers: 1 ctrl, 2 shift, 4 alt, 8 meta (the
// Windows or Super key: JS's metaKey, as in a browser). Any thread; a match takes no lock.
#include <atomic>
#include <mutex>

class KeyWants {
public:
    // One plugin more (or one less) wants it. Several can want the same one.
    void want(int vk, int mods, bool on) {
        if (vk < 0 || vk > 255 || mods < 0 || mods > 15) return;
        std::lock_guard<std::mutex> lk(mu_);
        std::atomic<int>& n = n_[vk | mods << 8];
        const int was = n.load(std::memory_order_relaxed);
        if (!on && was <= 0) return;
        const int d = on ? 1 : -1;
        n.store(was + d, std::memory_order_relaxed);
        if (mods & 8) meta_.fetch_add(d, std::memory_order_relaxed);
        all_.fetch_add(d, std::memory_order_relaxed);
    }
    // Whether any plugin wants any.
    bool any() const { return all_.load(std::memory_order_relaxed) > 0; }
    // The modifiers of the wanted combination this press is (as JS is told them), -1: it is none.
    // While none is wanted with the meta key, that key is left out of the match, so one read as held
    // when it isn't (after Win+L) can't stop every Ctrl combination matching.
    int match(int vk, int mods) const {
        if (vk < 0 || vk > 255 || mods < 0) return -1;
        mods &= meta_.load(std::memory_order_relaxed) > 0 ? 15 : 7;
        return n_[vk | mods << 8].load(std::memory_order_relaxed) > 0 ? mods : -1;
    }

private:
    std::mutex mu_;
    std::atomic<int> n_[256 * 16] = {};
    std::atomic<int> meta_{0}, all_{0};
};
