#pragma once
// The plugins' notices that wait while Cinder's own, about a question, is in Discord's notice bar (core/js.cpp). Each of them is
// shown after it: the Notices API waits for the one it sent (js/@api/Notices.js), and more can come from cinder.js meanwhile.
// No Phoenix and no JS in here: test/notice_turns_test.cpp runs it.
#include <cstdint>
#include <functional>
#include <mutex>
#include <utility>
#include <vector>

class NoticeTurns {
public:
    bool up() {
        std::lock_guard<std::mutex> lk(mu_);
        return up_;
    }
    void begin() {
        std::lock_guard<std::mutex> lk(mu_);
        up_ = true;
    }
    // False: nothing is up, so show() is the caller's to run. The same notice again takes the place it had.
    bool wait(uint64_t id, const std::function<void()>& show) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!up_) return false;
        for (auto& [known, old] : waiting_)
            if (known == id) { old = show; return true; }
        waiting_.emplace_back(id, show);
        return true;
    }
    void drop(uint64_t id) {
        std::lock_guard<std::mutex> lk(mu_);
        std::erase_if(waiting_, [&](const auto& w) { return w.first == id; });
    }
    // Cinder's is over: the others are shown, in the order they came in.
    void end() {
        std::vector<std::pair<uint64_t, std::function<void()>>> all;
        {
            std::lock_guard<std::mutex> lk(mu_);
            up_ = false;
            all.swap(waiting_);
        }
        for (const auto& [id, show] : all) show();
    }

private:
    std::mutex mu_;
    bool up_ = false;
    std::vector<std::pair<uint64_t, std::function<void()>>> waiting_;
};
