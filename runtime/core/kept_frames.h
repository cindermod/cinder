// The frames Cinder hands to Discord in place of the ones that came (core/gateway_events.cpp). The parsed event may
// borrow from the text, so a frame must live as long as the event does: Discord lets go of its own text once
// it has handled the event, a few seconds even for a READY. Nobody tells Cinder, so a frame is kept for two minutes at
// least (Linux and macOS: without the time the computer slept). After that the oldest go as soon as there are more than
// 4 MB of them. A READY can have 12 MB, and there is one for every new session.
// Portable; test/kept_frames_test.cpp.
#pragma once
#include <cstddef>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <utility>

class KeptFrames {
public:
    static constexpr size_t kFrames = 4096, kBytes = 4u << 20;
    static constexpr uint64_t kMs = 120000;

    // Its address stays until it is dropped: a deque moves nothing when only its ends change.
    const std::string* keep(std::string text, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        bytes_ += text.size();
        frames_.push_back({std::move(text), now_ms, now_ms});
        if (frames_.size() > kFrames) drop();
        drop_old(now_ms);
        return &frames_.back().text;
    }
    void forget(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        drop_old(now_ms);
    }
    // Discord gets this frame, which it got at seen_ms, once more: whether it is still there, and then it stays for as long as
    // a new one. A frame that was kept after that is another one at the address of one that was dropped.
    bool again(const std::string* text, uint64_t seen_ms, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        for (auto f = frames_.rbegin(); f != frames_.rend(); ++f)
            if (&f->text == text && f->made <= seen_ms) { f->at = now_ms; return true; }
        return false;
    }
    size_t bytes() { std::lock_guard<std::mutex> lk(mu_); return bytes_; }
    size_t count() { std::lock_guard<std::mutex> lk(mu_); return frames_.size(); }

private:
    struct Frame { std::string text; uint64_t at, made; };
    void drop() { bytes_ -= frames_.front().text.size(); frames_.pop_front(); }
    void drop_old(uint64_t now_ms) {
        while (bytes_ > kBytes && now_ms - frames_.front().at > kMs) drop();
    }
    std::mutex mu_;
    std::deque<Frame> frames_;   // newest at the back
    size_t bytes_ = 0;
};
