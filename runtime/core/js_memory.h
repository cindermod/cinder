// The memory of all JavaScript (core/js.cpp gives it 512 MB; an allocation above that fails, and with it whatever plugin
// code runs just then). On a big account the stores keep 175 to 270 MB after a day. At each sign-in the rewrite of a READY of
// 12 MB needs 119 MB more for half a second, and about 45 MB on top when the stores still read the one before
// (measured; test/sign_in_memory_test.cpp has one of 14 MB). Looked at once a minute on the JS thread:
//  - QuickJS collects cycles when the memory in use is half as much again as after the last collection. With more than
//    341 MB in use that point lies above the limit, so it would never collect again, and garbage alone would use up the
//    rest. The point is put back to 384 MB each time: one collection a minute at most, and only that near the limit.
//    The 128 MB above it are for the text of a rewritten READY, which is there twice: strings start no collection.
//    Any lower, and the rewrite itself would pay for a collection that finds nothing, while Discord waits for its READY.
//  - what was left after a collection is near the limit: the log says so once, before anything fails. Above 384 MB, as a
//    collection at that point may run while a READY is read, and then most of it is free again a moment later.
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
    static constexpr size_t kLimit = size_t(512) << 20, kCollectAt = size_t(384) << 20, kNear = size_t(400) << 20;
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
