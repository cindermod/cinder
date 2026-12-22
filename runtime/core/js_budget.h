#pragma once
// The clock of the JS time budgets (core/js.cpp JsScope). Not plat::now_ms: on Windows that is GetTickCount64, which
// moves in steps of about 16 ms. A budget of 10 ms that began just before a step was over after microseconds, and
// whatever call ran then was cut off ("interrupted at userColor", #401).
#include <chrono>
#include <cstdint>

inline uint64_t js_clock_ms() {
    return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
