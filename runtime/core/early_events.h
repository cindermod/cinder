#pragma once
// Gateway events that come while the plugins are still being loaded (core/js.cpp cinder_js_gateway_event). The gateway
// hooks go in before that (core/vpcore.cpp), and which events the plugins want isn't known yet: each is kept, in order,
// and handed on once they are loaded. READY and INITIAL_GUILD wait for the plugins themselves (core/js_lock.h
// js_lock_after_startup) and so does everything behind them, so this fills only when such a wait runs out, or when
// Discord's session is older than the hooks. Apart from QuickJS: test/early_events_test.cpp.
#include <cstddef>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <utility>

class EarlyEvents {
public:
    // Of text, for all of them. A large account's READY is about 10 MB.
    static constexpr size_t kMaxBytes = 64u << 20;
    using Text = std::shared_ptr<std::string>;
    struct Count { size_t kept = 0, bytes = 0, left_out = 0; };

    explicit EarlyEvents(size_t max_bytes = kMaxBytes) : max_(max_bytes) {}

    // From here events are kept.
    void begin() {
        std::lock_guard<std::mutex> lk(mu_);
        waiting_ = true;
    }
    // True: the event is dealt with (kept, or left out because there is no room). False: not waiting, hand it on as
    // usual. text() makes the copy, null for an event nobody may have; it isn't called for one that has no room (len).
    template <class Make>
    bool keep(const std::string& type, size_t len, Make&& text) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!waiting_) return false;
        // Once one is left out the later ones are too, however small: what the plugins get has no gap in it.
        if (count_.left_out || len > max_ - count_.bytes) { count_.left_out++; return true; }
        Text t = text();
        if (!t) return true;
        count_.kept++;
        count_.bytes += len;
        events_.push_back({type, std::move(t)});
        return true;
    }
    // The plugins are loaded: hand(type, text) for each, oldest first. An event that comes meanwhile waits in keep()
    // until all of them are handed on, and goes after them.
    template <class Hand>
    Count open(Hand&& hand) {
        std::lock_guard<std::mutex> lk(mu_);
        for (auto& [type, text] : events_) hand(type, std::move(text));
        return end();
    }
    // There will be no plugins: what was kept is freed.
    void drop() {
        std::lock_guard<std::mutex> lk(mu_);
        end();
    }

private:
    Count end() {
        std::deque<std::pair<std::string, Text>>().swap(events_);
        waiting_ = false;
        return std::exchange(count_, {});
    }
    std::mutex mu_;
    std::deque<std::pair<std::string, Text>> events_;
    const size_t max_;
    Count count_;
    bool waiting_ = false;
};
