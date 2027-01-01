#pragma once
#include "core/session_marker.h"
#include <chrono>
#include <cstdint>
#include <cstring>
#include <deque>
#include <string>
#include <thread>

namespace image_policy {
#ifdef CINDER_IMAGE_TEST_CLOCK   // test/inline_images_test.cpp: a clock the test moves on
using Clock = CINDER_IMAGE_TEST_CLOCK;
inline void wait(Clock::duration time) { Clock::wait(time); }
#else
using Clock = std::chrono::steady_clock;
inline void wait(Clock::duration time) { std::this_thread::sleep_for(time); }
#endif

// Whether BGRA pixels cover a round picture's whole disc, but for its soft edge. Larger ones than an avatar aren't looked at.
inline bool solid_disc(const uint8_t* px, uint32_t w, uint32_t h) {
    if (!px || !w || !h || w > 512 || h > 512) return false;
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++) {
            const float dx = (x + 0.5f) / w * 2 - 1, dy = (y + 0.5f) / h * 2 - 1;
            if (dx * dx + dy * dy < 0.94f && px[((size_t)y * w + x) * 4 + 3] < 250) return false;
        }
    return true;
}

inline bool allowed(const std::string& url) {
    if (url.size() > 4096 || (url.rfind("https://cdn.discordapp.com/", 0) != 0 &&
                              url.rfind("https://media.discordapp.net/", 0) != 0)) return false;
    for (unsigned char c : url) {
        if (c <= 0x20 || c == 0x7f || c == '\\') return false;
    }
    return true;
}

// Called under the image cache lock. Retry on demand so neither repeated
// paints nor a failed request can start a background retry loop.
struct FetchState {
    using Clock = image_policy::Clock;
    bool loading = false;
    Clock::time_point retry_at = (Clock::time_point::min)();

    bool may_begin(Clock::time_point now = Clock::now()) const { return !loading && now >= retry_at; }

    bool begin(bool loaded, Clock::time_point now = Clock::now()) {
        if (loaded || !may_begin(now)) return false;
        loading = true;
        return true;
    }

    void finish(bool loaded, int status, Clock::time_point now = Clock::now()) {
        loading = false;
        if (loaded) return;
        // Network errors, timeouts and server errors can clear quickly.
        // Leave longer for rate limits, missing images and decoding failures.
        const bool transient = status == 0 || status == 408 || status >= 500;
        retry_at = now + (transient ? std::chrono::seconds(30) : std::chrono::minutes(5));
    }
};

// How long a picture is kept after its last use (a marker made or a paint), whatever else needs a
// slot. That is every picture a component still renders, seen or not: MessageAccessories renders those
// of the open channel's newest 80 messages every second. So a window can get fewer than 240 (#480). cinder/ui.js renders the open components once a second: with more pictures than slots, each
// render would otherwise take the slots of pictures it still shows, which the next one downloads
// again, for as long as they are open. This way the ones too many stay blank until others are gone.
constexpr auto kept = std::chrono::seconds(3);

// Four variation selectors distinguish a cached line from a replacement in the same slot.
// IDs start at one and never wrap. Zero also means an invalid or incomplete marker.
constexpr uint32_t limit = 240u * 240 * 240 * 240;
inline constexpr size_t encoded_bytes = 4 * session_marker::digit_bytes;
inline std::string encode(uint32_t id) {
    std::string bytes;
    for (int i = 0; i < 4; ++i) {
        uint32_t digit = id % 240;
        id /= 240;
        session_marker::append_digit(bytes, digit);
    }
    return bytes;
}
inline uint32_t decode(const uint8_t* t, size_t n) {
    if (n < encoded_bytes) return 0;
    uint32_t id = 0;
    for (size_t j = 4; j > 0; --j) {
        size_t i = (j - 1) * session_marker::digit_bytes;
        if (std::memcmp(t + i + 4, session_marker::separator, sizeof(session_marker::separator) - 1)) return 0;
        if (t[i] != 0xf3 || t[i+1] != 0xa0 || t[i+2] < 0x84 || t[i+2] > 0x87 ||
            (t[i+3] & 0xc0) != 0x80) return 0;
        unsigned digit = (t[i+2] - 0x84) * 64 + (t[i+3] - 0x80);
        if (digit >= 240) return 0;
        id = id * 240 + digit;
    }
    return id;
}

// The most Cinder downloads for pictures, whatever asks for them: kAtOnce at the same time and
// kPerMinute started in any minute. On purpose it knows nothing of slots, markers or renders, so a
// mistake there can't become a flood of requests to Discord. Called under the image cache lock.
struct Downloads {
    using Clock = FetchState::Clock;
    static constexpr int kAtOnce = 6;
    static constexpr size_t kPerMinute = 240;

    // True: one may start now, and is counted. Else it has to wait.
    bool start(Clock::time_point now = Clock::now()) {
        expire(now);
        if (active_ >= kAtOnce || started_.size() >= kPerMinute) return false;
        ++active_;
        started_.push_back(now);
        return true;
    }
    void done() { if (active_ > 0) --active_; }
    int active() const { return active_; }
    // How long until the minute allows another one (0: now).
    Clock::duration minute_full_for(Clock::time_point now = Clock::now()) {
        expire(now);
        return started_.size() < kPerMinute ? Clock::duration::zero() : started_.front() + std::chrono::minutes(1) - now;
    }

private:
    void expire(Clock::time_point now) {
        while (!started_.empty() && now - started_.front() >= std::chrono::minutes(1)) started_.pop_front();
    }
    int active_ = 0;
    std::deque<Clock::time_point> started_;   // in the last minute, oldest first
};

template<class Slot, size_t N, class Reusable>
int oldest(const Slot (&slots)[N], Reusable reusable) {
    int index = -1;
    for (size_t i = 0; i < N; ++i) {
        if ((index < 0 || slots[i].used < slots[index].used) && reusable(slots[i]))
            index = static_cast<int>(i);
    }
    return index;
}

// The slot of the picture `key`, or one it may have (found = false: the caller clears it and makes
// it the picture's), or -1: all are loading, in use or used within `kept`.
template<class Slot, size_t N, class Reusable>
int slot_for(const Slot (&slots)[N], const std::string& key, bool& found, Reusable reusable,
             FetchState::Clock::time_point now = FetchState::Clock::now()) {
    for (size_t i = 0; i < N; ++i)
        if (slots[i].key == key) { found = true; return static_cast<int>(i); }
    found = false;
    return oldest(slots, [&](const Slot& s) { return !s.fetch.loading && now >= s.keep_until && reusable(s); });
}

// Pictures that are no longer shown give their memory back, and are downloaded again when they are asked for or
// painted once more. The longest unused goes first: while all of them take more than `few`, each that was not used for
// `idle`, and while they take more than `budget`, each that was not within `kept`. `few` are kept for good: a window
// nothing changes in is not painted either, and its pictures would be blank for a moment at the next change.
// bytes: what a slot's picture takes, 0 without one.
constexpr auto idle = std::chrono::minutes(2);
constexpr size_t budget = 64u << 20;
inline size_t few = 8u << 20;   // (a test sets it)

template<class Slot, size_t N, class Reusable, class Release>
void give_back(Slot (&slots)[N], Reusable reusable, Release release, FetchState::Clock::time_point now = FetchState::Clock::now()) {
    size_t total = 0;
    for (const Slot& s : slots) total += s.bytes;
    while (total > few) {
        const int i = oldest(slots, [&](const Slot& s) {
            return s.bytes && now >= s.keep_until && (total > budget || now - s.keep_until >= idle) && reusable(s);
        });
        if (i < 0) return;
        total -= slots[i].bytes;
        release(slots[i]);
    }
}

// When to draw the window again for pictures that arrive: at once for the first, then for all of them together every
// `gap`. A redraw takes milliseconds of Phoenix's UI thread, and forty avatars arrive one by one.
struct Redraws {
    using Clock = FetchState::Clock;
    static constexpr auto gap = std::chrono::milliseconds(250);
    enum class Do { now, later, nothing };   // later: once wait(gap) is over, tell `waited`; nothing: that one is on its way
    Do arrived(Clock::time_point t = Clock::now()) {
        if (waiting_) return Do::nothing;
        if (t - last_ < gap) { waiting_ = true; return Do::later; }
        last_ = t;
        return Do::now;
    }
    void waited(Clock::time_point t = Clock::now()) { waiting_ = false; last_ = t; }

private:
    Clock::time_point last_ = Clock::time_point{} - gap;
    bool waiting_ = false;
};

// A marker was made for the picture in s, or it was painted.
template<class Slot>
void touch(Slot& s, uint64_t& access, FetchState::Clock::time_point now = FetchState::Clock::now()) {
    s.used = ++access;
    s.keep_until = now + kept;
}
}
