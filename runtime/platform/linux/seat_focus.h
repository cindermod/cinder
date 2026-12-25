#pragma once
// Which of Phoenix's surfaces its Wayland keyboards or pointers are on (platform/linux/keys.cpp), from their
// enter and leave events. Apart from libwayland, so test/held_keys_test.cpp runs it. Events come on
// Phoenix's Wayland thread and are read on any.
#include <atomic>

class SeatFocus {
public:
    // The keyboards or pointers whose events come here, until gone() is told. False: no room for another.
    bool listen(const void* device) {
        for (auto& s : seats_) if (s.device.load(std::memory_order_relaxed) == device) return true;
        for (auto& s : seats_) {
            const void* free = nullptr;
            if (s.device.compare_exchange_strong(free, device)) return true;
        }
        return false;
    }
    void enter(const void* device, const void* surface) { set(device, surface); }
    void leave(const void* device) { set(device, nullptr); }
    // Any Wayland object is destroyed: a device that goes away, or a surface under one (a menu that closes),
    // says no leave.
    void gone(const void* object) {
        if (!object) return;
        for (auto& s : seats_) {
            const void* same = object;
            if (s.surface.load(std::memory_order_relaxed) == object) s.surface.compare_exchange_strong(same, nullptr);
            same = object;
            if (s.device.load(std::memory_order_relaxed) != object) continue;
            s.surface.store(nullptr, std::memory_order_relaxed);
            s.device.compare_exchange_strong(same, nullptr);
        }
    }
    // 1: one is on a surface of Phoenix's, 0: none is, -1: none is listened to.
    int on() const {
        int r = -1;
        for (auto& s : seats_) {
            if (!s.device.load(std::memory_order_relaxed)) continue;
            if (s.surface.load(std::memory_order_relaxed)) return 1;
            r = 0;
        }
        return r;
    }

private:
    struct Seat { std::atomic<const void*> device{nullptr}, surface{nullptr}; } seats_[4];   // one for each seat
    void set(const void* device, const void* surface) {
        for (auto& s : seats_)
            if (s.device.load(std::memory_order_relaxed) == device) s.surface.store(surface, std::memory_order_relaxed);
    }
};
