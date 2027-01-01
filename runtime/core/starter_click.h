#pragma once
#include <atomic>
#include <cstdint>
#include <memory>

namespace dev_files {
// UI thread only. A quick save can finish before the second half of a double click.
// A slow save owns its ticket until the worker finishes, even after the time limit.
class StarterClick {
    std::weak_ptr<std::atomic<bool>> pending;
    uint64_t last = 0;
    bool clicked = false;
public:
    static constexpr bool accept(bool busy, bool again, uint64_t elapsed) {
        return !busy && (!again || elapsed >= 500);
    }
    std::shared_ptr<std::atomic<bool>> begin(uint64_t now) {
        if (!accept(!pending.expired(), clicked, now - last)) return {};
        auto started = std::make_shared<std::atomic<bool>>(false);
        pending = started;
        clicked = true;
        last = now;
        return started;
    }
    bool failed(const std::shared_ptr<std::atomic<bool>>& started) {
        // All platforms drop the worker capture if the thread could not start.
        if (started.use_count() != 1 || started->load()) return false;
        clicked = false;
        return true;
    }
};
}
