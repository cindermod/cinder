// See painting_view.h.
#include "ui/painting_view.h"
#include "core/seh.h"
#include "core/symbols.h"

namespace {

constexpr uint64_t kMostViews = 4096;   // one inside the other: far more than Phoenix nests

// The Vec is {capacity, pointer, length}, and `at` is the pointer's place.
uint64_t last_of(const uint8_t* window, int64_t at) {
    SEH_TRY {
        const uint64_t cap = *(const uint64_t*)(window + at - 8), len = *(const uint64_t*)(window + at + 8);
        const uint64_t* views = *(const uint64_t* const*)(window + at);
        if (!len || len > cap || cap > kMostViews || (uintptr_t)views < 0x10000 || (uintptr_t)views % 4) return 0;
        return views[len - 1];
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

}  // namespace

uint64_t painting_view(const void* window) {
    static const int64_t at = [] {
        const int64_t f = cinder_field_opt("window_view_stack", 0);
        return f >= 0x1000 && f < 0x10000 && f % 8 == 0 ? f : (int64_t)0;
    }();
    return at && window ? last_of((const uint8_t*)window, at) : 0;
}
