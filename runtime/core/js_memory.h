// The memory of all JavaScript (core/js.cpp gives it 256 MB; an allocation above that fails, and with it whatever plugin
// code runs just then). Looked at once a minute on the JS thread:
//  - QuickJS collects cycles when the memory in use is half as much again as after the last collection. With more than
//    170 MB in use that point lies above the limit, so it would never collect again, and garbage alone would use up the
//    rest. The point is put back to 224 MB each time: one collection a minute at most, and only that near the limit.
//  - what was left after a collection is near the limit: the log says so once, before anything fails.
//  - with CINDER_DIAG=1, what is in use.
// Tested by test/js_memory_test.cpp.
#pragma once
#include <cstddef>
#include <cstdint>
extern "C" {
#include "quickjs.h"
}

class JsMemory {
public:
    static constexpr size_t kLimit = size_t(256) << 20, kCollectAt = size_t(224) << 20, kNear = size_t(200) << 20;
    static constexpr uint64_t kEveryMs = 60000;

    // True once a minute. *left: the bytes in use after the last collection, when that is near the limit for the first
    // time (else 0). To be called in a JS scope: nothing else uses the runtime meanwhile.
    bool look(JSRuntime* rt, uint64_t now_ms, size_t* left) {
        *left = 0;
        if (looked_ && now_ms - at_ < kEveryMs) return false;
        looked_ = true; at_ = now_ms;
        const size_t next = JS_GetGCThreshold(rt);   // one and a half times what the last collection left
        if (next > kCollectAt) JS_SetGCThreshold(rt, kCollectAt);
        if (next > kNear + kNear / 2 && !said_) { said_ = true; *left = next / 3 * 2; }
        return true;
    }

private:
    bool looked_ = false, said_ = false;
    uint64_t at_ = 0;
};
