#pragma once
// The frames Phoenix got instead of Discord's (core/gateway_events.cpp). It may borrow from one after it has
// parsed it, for how long isn't known, so they stay for a long while: the last 4096, or those of the last five
// minutes and the last 256 at least when they are more than 8 MB together. (A READY that a plugin changed is
// 12 MB for a big account, and used to stay until 4096 more frames were changed.)
#include <chrono>
#include <deque>
#include <memory>
#include <string>
#include <vector>

class KeptFrames {
public:
    using Clock = std::chrono::steady_clock;
    using Frame = std::shared_ptr<const std::string>;
    static constexpr size_t kFrames = 4096, kAtLeast = 256, kBytes = 8u << 20;
    static constexpr std::chrono::minutes kFor{5};

    // Keeps one more; returns those that go.
    std::vector<Frame> add(Frame frame, Clock::time_point now) {
        std::vector<Frame> old;
        bytes_ += frame->size();
        kept_.push_back({std::move(frame), now});
        while (kept_.size() > kFrames || (bytes_ > kBytes && kept_.size() > kAtLeast && now - kept_.front().at > kFor)) {
            bytes_ -= kept_.front().frame->size();
            old.push_back(std::move(kept_.front().frame));
            kept_.pop_front();
        }
        return old;
    }
    size_t bytes() const { return bytes_; }
    size_t size() const { return kept_.size(); }

private:
    struct Kept { Frame frame; Clock::time_point at; };
    std::deque<Kept> kept_;   // newest at the back
    size_t bytes_ = 0;
};
