#pragma once
// test/inline_images_test.cpp's clock, for core/image_policy.h: it stands still until the test moves it.
#include <chrono>
struct TestClock {
    using duration = std::chrono::steady_clock::duration;
    using rep = duration::rep;
    using period = duration::period;
    using time_point = std::chrono::time_point<TestClock>;
    static constexpr bool is_steady = true;
    static time_point now() noexcept;
    static void wait(duration time);
};
