#pragma once
// Hooks made at start go in together. MinHook stops every other thread of the process, fixes their
// instruction pointers and resumes them for each MH_EnableHook: with Phoenix's many threads that is
// tens of milliseconds a hook on a slow machine, and Cinder makes about seventy at start. In a batch
// each hook is created and queued (MH_QueueEnableHook), and MH_ApplyQueued writes all of them under
// one stop.
//
// MH_ApplyQueued stops at the first hook it can't write and leaves the rest of the queue as it is,
// so after it every hook of the batch is asked again with MH_EnableHook: one that went in answers
// MH_ERROR_ENABLED without stopping anything, one that didn't is tried on its own. A hook removed
// before the batch was applied (its caller gave up on a later step) answers MH_ERROR_NOT_CREATED
// and is not counted as a failure. Outside a batch a hook goes in at once, as before: hooks that
// plugins make or remove later are not held back.
//
// Only the thread that began the batch queues into it. A plugin that hooks from a thread of its own
// while a batch is open (NoSystemBadge's taskbar thread) gets its hook in at once, as outside one:
// the queue is never touched by two threads.
//
// Hooks that only work together (a pair like gateway_parse_a/_b, or a plugin's two halves) form a
// unit (HookUnit below): an installer is told MH_OK when its hook is queued, so it can't undo the
// other half itself when the write fails later. When one hook of a unit doesn't go in, apply() turns
// the others of that unit off again: both or neither, as when each went in at once. A hook of the
// unit that couldn't even be made (its function missing, the create refused) marks the unit as
// broken too (fail_unit; cinder_hook does it). And a caller that sets a flag of its own once its
// hook is queued can be told when the hook didn't go in after all (when_out).
//
// The logic is a template over the hook library so test/hook_batch_test.cpp can run it against a
// stand-in; core/symbols.cpp instantiates it with MinHook.
#include <MinHook.h>

#include <chrono>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace hook_batch {

struct Outcome {
    std::string name;   // as the caller named it (core/symbols.cpp takes the symbol map's name when it gave none)
    void* target;
    int status;         // the library's code: ok, or why it isn't in
    bool alone;         // went in on its own after MH_ApplyQueued
    bool partner = false;   // was in, turned off again: another hook of its unit didn't go in
};

struct Result {
    std::string batch;
    int queued = 0, in = 0, alone = 0, removed = 0, failed = 0, partners_off = 0;
    int apply_status = 0;
    double ms = 0;
    std::vector<void*> not_in;          // the targets of those that failed, were removed or turned off again
    std::vector<Outcome> not_at_once;   // alone, failed or turned off again, in the order they were queued
};

// Lib: int create(void* target, void* detour, void** orig); int enable(void*); int disable(void*);
// int queue_enable(void*); int queue_disable(void*); int apply_queued(); and the codes ok, enabled,
// not_created.
template <class Lib>
class Batch {
public:
    explicit Batch(Lib& lib) : lib_(lib) {}

    // Whether this thread's hooks are queued now (a batch is open, and this thread began it).
    bool open() const { return mine(); }

    void begin(const char* name) {
        std::lock_guard<std::mutex> lk(mu_);
        open_ = true;
        owner_ = std::this_thread::get_id();
        name_ = name;
        queued_.clear();
        broken_.clear();
        unit_ = 0;
        unit_depth_ = 0;
        t0_ = std::chrono::steady_clock::now();
    }

    // Enables a created hook: queued while this thread's batch is open, at once otherwise.
    int enable(void* target, const char* name = "") {
        if (!mine()) return lib_.enable(target);
        int st = lib_.queue_enable(target);
        if (st == lib_.ok) queued_.push_back({name ? name : "", target, unit_});
        return st;
    }

    // MH_CreateHook, then enable().
    int hook(const char* name, void* target, void* detour, void** orig) {
        int st = lib_.create(target, detour, orig);
        return st == lib_.ok ? enable(target, name) : st;
    }

    // The hooks this thread queues from begin_unit() to end_unit() go in together or not at all.
    // Nested: the outer unit holds. Outside this thread's batch: nothing to do (each goes in at once,
    // and its caller sees the result).
    void begin_unit() {
        if (!mine()) return;
        if (unit_depth_++ == 0) unit_ = ++units_;
    }
    void end_unit() {
        if (!mine() || unit_depth_ == 0) return;
        if (--unit_depth_ == 0) unit_ = 0;
    }
    // A hook of this thread's open unit couldn't be made: the rest of the unit doesn't go in either.
    void fail_unit() {
        if (mine() && unit_) broken_.push_back(unit_);
    }
    // fn runs in apply() if the hook queued last for target doesn't go in (it failed, or its unit
    // did). Outside this thread's batch: nothing (the caller has seen the result already).
    void when_out(void* target, void (*fn)()) {
        if (!mine()) return;
        for (size_t i = queued_.size(); i-- > 0;)
            if (queued_[i].target == target) { queued_[i].when_out = fn; return; }
    }

    // Writes the queued hooks and closes the batch. Not this thread's open batch: an empty result.
    Result apply() {
        Result r;
        if (!mine()) return r;
        {
            std::lock_guard<std::mutex> lk(mu_);
            open_ = false;
            r.batch = name_;
        }
        r.queued = (int)queued_.size();
        r.apply_status = queued_.empty() ? lib_.ok : lib_.apply_queued();
        std::vector<int> state(queued_.size(), 0);   // 1 in, 0 removed, -1 failed, -2 off again with its unit
        for (size_t i = 0; i < queued_.size(); i++) {
            const Queued& q = queued_[i];
            int st = lib_.enable(q.target);
            if (st == lib_.enabled) { r.in++; state[i] = 1; }
            else if (st == lib_.ok) { r.in++; r.alone++; state[i] = 1; r.not_at_once.push_back({q.name, q.target, st, true}); }
            else if (st == lib_.not_created) { r.removed++; r.not_in.push_back(q.target); }
            else {
                r.failed++;
                state[i] = -1;
                r.not_in.push_back(q.target);
                r.not_at_once.push_back({q.name, q.target, st, false});
                // MinHook keeps a hook it couldn't write marked as queued: the next batch's MH_ApplyQueued
                // would stop at it again (each of that batch's hooks then goes in alone) or put it in
                // later without its partner. Taken off the queue, it stays out.
                lib_.queue_disable(q.target);
            }
        }
        // A unit with a hook that isn't in (or couldn't be made): the rest of it goes off again.
        for (size_t i = 0; i < queued_.size(); i++) {
            if (state[i] != 1 || queued_[i].unit == 0) continue;
            bool broken = false;
            for (unsigned u : broken_) broken = broken || u == queued_[i].unit;
            for (size_t j = 0; j < queued_.size(); j++)
                if (state[j] == -1 && queued_[j].unit == queued_[i].unit) broken = true;
            if (!broken) continue;
            int st = lib_.disable(queued_[i].target);
            // and off the queue: macOS' MH_ApplyQueued stops at its first failure and leaves the hooks
            // after it marked, so a later batch would put this one in again without its partner
            lib_.queue_disable(queued_[i].target);
            r.in--;
            r.partners_off++;
            state[i] = -2;
            r.not_in.push_back(queued_[i].target);
            r.not_at_once.push_back({queued_[i].name, queued_[i].target, st, false, true});
        }
        for (size_t i = 0; i < queued_.size(); i++)
            if (state[i] < 0 && queued_[i].when_out) queued_[i].when_out();
        broken_.clear();
        queued_.clear();
        r.ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0_).count();
        return r;
    }

private:
    struct Queued { std::string name; void* target; unsigned unit; void (*when_out)() = nullptr; };
    bool mine() const {
        std::lock_guard<std::mutex> lk(mu_);
        return open_ && owner_ == std::this_thread::get_id();
    }
    Lib& lib_;
    mutable std::mutex mu_;          // open_, owner_ and name_: other threads read open_ and owner_
    bool open_ = false;
    std::thread::id owner_{};
    std::string name_;
    std::vector<Queued> queued_;     // the owner's only
    std::vector<unsigned> broken_;   // units with a hook that couldn't be made; the owner's only
    unsigned unit_ = 0, units_ = 0;  // the owner's only
    int unit_depth_ = 0;
    std::chrono::steady_clock::time_point t0_{};
};

}  // namespace hook_batch

// core/symbols.cpp, with MinHook. One batch at a time; Cinder's start thread begins and applies it.
// begin: from here hooks are queued. apply: writes them under one stop of the other threads, logs
// the batch (hooks, how many went in at once, on their own, failed, its milliseconds) and returns
// how many are in.
void cinder_hooks_begin(const char* batch);
int cinder_hooks_apply();
// MH_EnableHook for a hook made with MH_CreateHook: queued while a batch is open, at once otherwise.
// Returns MinHook's status (MH_OK when queued; a hook that the batch can't write is logged then).
// name: for the log and the health list. Without one it is the target's name in the symbol map, so a hook on
// anything else (a Windows function, a method) has to give one (test/hook_names_test.mjs).
MH_STATUS cinder_enable_hook(void* target, const char* name = nullptr);
// The hooks enabled while one is alive go in together or not at all (see above). For an installer
// whose hooks only work as a whole: `HookUnit unit;` before its first enable.
void cinder_hooks_unit_begin();
void cinder_hooks_unit_end();
// The open unit can't be whole (one of its hooks couldn't be made): none of it goes in. cinder_hook
// says so itself for a hook it can't make.
void cinder_hooks_unit_fail();
// fn runs if the hook just enabled for target is in this thread's batch and doesn't go in after all
// (a flag set for it is turned off there). Outside a batch nothing: the caller saw the result.
void cinder_hooks_when_out(void* target, void (*fn)());
struct HookUnit {
    HookUnit() { cinder_hooks_unit_begin(); }
    ~HookUnit() { cinder_hooks_unit_end(); }
    HookUnit(const HookUnit&) = delete;
    HookUnit& operator=(const HookUnit&) = delete;
};
