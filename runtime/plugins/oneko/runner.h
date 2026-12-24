// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// One cat at a time: starts the thread it lives in, waits until that says whether it got its window, and forgets a thread
// that has ended. Without Windows in it, for test/oneko_test.cpp; native.cpp has the thread. Stop tells a thread to end:
// ok() (it could be made) and set().
#pragma once
#include <chrono>
#include <future>
#include <memory>
#include <mutex>

namespace oneko {

template <class Stop>
class Runner {
public:
    struct Run {
        Stop stop;
        std::promise<bool> up;   // set once by its thread, before ended(): whether the cat is there
    };
    using Ref = std::shared_ptr<Run>;

    // launch(run) starts the thread. True when a cat is there, also one from before.
    template <class Launch>
    bool on(Launch launch, std::chrono::milliseconds patience = std::chrono::seconds(2)) {
        std::lock_guard<std::mutex> lk(mu_);
        if (now_) return true;
        auto run = std::make_shared<Run>();
        if (!run->stop.ok()) return false;
        std::future<bool> up = run->up.get_future();
        if (!launch(run)) return false;
        if (up.wait_for(patience) != std::future_status::ready || !up.get()) {
            run->stop.set();   // one that is only slow goes again as soon as it is there
            return false;
        }
        now_ = std::move(run);
        return true;
    }
    void off() {
        std::lock_guard<std::mutex> lk(mu_);
        if (now_) now_->stop.set();   // its thread takes the window away
        now_.reset();
    }
    // The thread of this run is at its end. A newer one stays.
    void ended(const Ref& run) {
        std::lock_guard<std::mutex> lk(mu_);
        if (now_ == run) now_.reset();
    }

private:
    std::mutex mu_;
    Ref now_;
};

}  // namespace oneko
