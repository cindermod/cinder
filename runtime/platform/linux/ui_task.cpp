// A task of Cinder's in the queue of Phoenix's UI thread, as Phoenix's own background work comes back
// to that thread. An idle Phoenix sleeps in its main loop: it draws no frame, so nothing Cinder hooks
// runs there, for up to a minute. This wakes it, on X11 and on Wayland.
//
// gpui: LinuxDispatcher::dispatch_on_main_thread(&self, Runnable, Priority) puts the task into the main
// loop's queue and writes to the eventfd the loop waits for (symbol ui_task_post,
// scanner/src/finders/tasks.rs). A Runnable is one pointer to async-task's header, which starts with its
// vtable. The loop reads the task's Location and the time it was queued, for its timings, and calls
// the vtable's run (fields ui_task_location, ui_task_time, ui_task_run). So Cinder's task is a header
// of its own, whose run calls Cinder's function: the main loop runs it like one of Phoenix's, with nothing of
// Phoenix borrowed.
//
// The dispatcher, a Priority and a Location are taken from the first task that Phoenix queues itself. They
// also show whether tasks look as expected; if not, Cinder never queues one.
//
// Phoenix's own tasks change its App inside App::update, which counts the updates under way (field
// app_pending_updates) and, at the end of the outermost one, applies what they left (symbol app_update_end:
// App::finish_update). ui_update_end does the same around nothing.
#include "platform/linux/ui_task.h"

#include <time.h>
#include <windows.h>

#include <atomic>
#include <cstdint>
#include <cstring>

#include "core/health.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"

namespace {

using Post = void (*)(void* self, void* runnable, uint32_t priority);
Post g_post = nullptr;
void (*g_fn)() = nullptr;
void (*g_update_end)(void* app) = nullptr;
int64_t g_pending = -1;                             // app_pending_updates
int64_t g_run = -1, g_location = -1, g_time = -1;   // the fields

constexpr int kSlots = 16, kWords = 16;
struct Task { const void* const* vtable; uint64_t words[kWords - 1]; };
const void* g_vtable[kSlots];
Task g_task;

std::atomic<void*> g_self{nullptr};   // Phoenix's dispatcher, once a task of its own was seen
uint32_t g_priority = 0;              // of that task, set before g_self, as its location in g_task
std::atomic<bool> g_seen{false};
std::atomic<bool> g_posted{false};    // g_task is in the queue: nobody else touches it

bool run(void*) {
    // Before fn: what asks from now on gets another. An exchange, and acq_rel, as in ui_task_post: who found the
    // task still queued there posts none, so fn has to see what that thread changed before it asked.
    g_posted.exchange(false, std::memory_order_acq_rel);
    g_fn();
    return false;
}
// The vtable's other entries: a queue that is dropped at exit drops its tasks.
void nothing() {}

bool in_image(const void* p) { return p >= cinder_exe_base() && p < cinder_exe_end(); }

// Whether a task of Phoenix's is laid out as the fields say, in a dispatcher that is an Arc's value.
bool as_expected(const void* self, const uint8_t* task) {
    SEH_TRY {
        const void* const* vt = *(const void* const* const*)task;
        if (!in_image(vt) || !in_image(vt[g_run / 8])) return false;
        // &'static Location: {&str, line, column}
        const uint8_t* at = *(const uint8_t* const*)(task + g_location);
        if (!in_image(at) || !in_image(*(const void* const*)at)) return false;
        uint64_t len = *(const uint64_t*)(at + 8);
        uint32_t line = *(const uint32_t*)(at + 16);
        if (!len || len > 4096 || !line || line > 1000000) return false;
        if (*(const uint32_t*)(task + g_time + 8) >= 1000000000u) return false;   // an Instant's nanoseconds
        // Arc: {strong, weak, value}
        uint64_t strong = *(const uint64_t*)((const uint8_t*)self - 16), weak = *(const uint64_t*)((const uint8_t*)self - 8);
        return strong && strong < (1u << 24) && weak && weak < (1u << 24);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void look(void* self, const uint8_t* task, uint32_t priority) {
    if (!as_expected(self, task)) {
        vp_log("ui task: Phoenix's tasks look different on this build, what waits for a frame can come late");
        cinder_health("hook", "ui_task_post", false, "Phoenix's tasks look different: toasts and redraws can come late");
        return;
    }
    memcpy((uint8_t*)&g_task + g_location, task + g_location, 8);
    g_priority = priority;
    __atomic_add_fetch((uint64_t*)((uint8_t*)self - 16), 1, __ATOMIC_RELAXED);   // Arc::clone, kept: it outlives Phoenix's exit
    g_self.store(self, std::memory_order_release);
    vp_log("ui task: ready");
}

void post_hook(void* self, void* runnable, uint32_t priority) {
    // before the queue has it: it may have run and be gone right after
    if (!g_seen.load(std::memory_order_relaxed) && !g_seen.exchange(true)) look(self, (const uint8_t*)runnable, priority);
    g_post(self, runnable, priority);
}

}  // namespace

bool ui_task_install(void (*fn)()) {
    g_pending = cinder_field_opt("app_pending_updates", -1);
    if (g_pending >= 8 && g_pending < 0x4000 && g_pending % 8 == 0) g_update_end = (void (*)(void*))cinder_symbol_opt("app_update_end");
    if (!g_update_end) {
        vp_log("ui task: the end of an update not found on this build, a redraw can come late on Wayland");
        cinder_health("symbol", "app_update_end", false, "not found for this build: a redraw can come late on Wayland");
    }
    g_run = cinder_field_opt("ui_task_run", -1);
    g_location = cinder_field_opt("ui_task_location", -1);
    g_time = cinder_field_opt("ui_task_time", -1);
    // offsets of 8 bytes each, after the header's vtable (and the Instant takes 16)
    auto fits = [](int64_t off, int64_t from, int64_t end) { return off >= from && off < end && off % 8 == 0; };
    if (!cinder_symbol_opt("ui_task_post") || !fits(g_run, 0, kSlots * 8) || !fits(g_location, 8, kWords * 8) ||
        !fits(g_time, 8, kWords * 8 - 8) || g_location == g_time || g_location == g_time + 8) {
        vp_log("ui task: Phoenix's task queue not found on this build, what waits for a frame can come late");
        cinder_health("hook", "ui_task_post", false, "not found for this build: toasts and redraws can come late");
        return false;
    }
    for (auto& e : g_vtable) e = (const void*)&nothing;
    g_vtable[g_run / 8] = (const void*)&run;
    g_task.vtable = g_vtable;
    g_fn = fn;
    return cinder_hook("ui_task_post", (void*)&post_hook, (void**)&g_post);
}

void ui_update_end(void* app) {
    if (!g_update_end || !app) return;
    uint64_t* pending = (uint64_t*)((uint8_t*)app + g_pending);
    if (*pending) return;   // inside one of Phoenix's: that one ends by itself
    *pending = 1;
    g_update_end(app);
}

bool ui_task_post() {
    void* self = g_self.load(std::memory_order_acquire);
    if (!self) return false;
    if (g_posted.exchange(true, std::memory_order_acq_rel)) return true;
    timespec now;   // std::time::Instant is CLOCK_MONOTONIC
    clock_gettime(CLOCK_MONOTONIC, &now);
    uint8_t* task = (uint8_t*)&g_task;
    int64_t sec = now.tv_sec;
    uint32_t nsec = (uint32_t)now.tv_nsec;
    memcpy(task + g_time, &sec, 8);
    memcpy(task + g_time + 8, &nsec, 4);
    g_post(self, task, g_priority);
    return true;
}
