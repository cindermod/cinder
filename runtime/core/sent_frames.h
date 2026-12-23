#pragma once
// The gateway frames Cinder changed, kept for a while after they were handed to Phoenix (core/gateway_out.cpp,
// platform/mac/gateway_mac.cpp). The websocket library copies a frame into its buffer at once, but when that is full it
// hands the frame back, to be sent later: it still points at Cinder's text then. So the last few stay, and each is
// overwritten before its memory goes.
#include <cstddef>
#include <deque>
#include <mutex>
#include <string>

class SentFrames {
public:
    static constexpr size_t kKept = 8;
    // Where the text is from now on, until kKept newer ones came.
    const std::string& keep(std::string text) {
        std::lock_guard<std::mutex> lk(mu_);
        frames_.push_back(std::move(text));   // (a deque's elements stay where they are when others come and go at its ends)
        while (frames_.size() > kKept) {
            wipe(frames_.front());
            frames_.pop_front();
        }
        return frames_.back();
    }
    static void wipe(std::string& s) {
        volatile char* p = s.data();
        for (size_t i = 0; i < s.size(); i++) p[i] = 0;
    }

private:
    std::mutex mu_;
    std::deque<std::string> frames_;
};
