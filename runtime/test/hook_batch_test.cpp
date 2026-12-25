// core/hook_batch.h against a stand-in hook library: no threads, nothing patched.
//   test\hook_batch_test.cmd (MSVC) or sh test/hook_batch_test.sh (Linux, macOS)
#include "core/hook_batch.h"
#include <cstdio>
#include <set>
#include <string>
#include <thread>
#include <vector>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// MinHook's behaviour, as far as the batch relies on it: create, enable (stops the threads: counted),
// queue, apply (one stop for all; stops at the first hook it can't write, the rest stay queued).
struct FakeLib {
    static constexpr int ok = 0, enabled = 5, not_created = 4, already_created = 3, protect = 11;
    std::set<void*> created, on, queued;
    std::set<void*> refuse;          // can't be written (VirtualProtect fails) until cleared
    std::set<void*> refuse_once;     // can't be written the first time only
    std::vector<void*> apply_order;  // what apply wrote, in order
    int stops = 0;                   // how often all threads were stopped

    int create(void* t, void*, void** orig) {
        if (created.count(t)) return already_created;
        created.insert(t);
        if (orig) *orig = t;
        return ok;
    }
    int write(void* t) {
        if (refuse.count(t)) return protect;
        if (refuse_once.erase(t)) return protect;
        on.insert(t);
        return ok;
    }
    int enable(void* t) {
        if (!created.count(t)) return not_created;
        if (on.count(t)) return enabled;   // no stop
        stops++;
        return write(t);
    }
    int disable(void* t) {
        if (!created.count(t)) return not_created;
        if (!on.count(t)) return 6;   // MH_ERROR_DISABLED
        stops++;
        on.erase(t);
        return ok;
    }
    int queue_enable(void* t) {
        if (!created.count(t)) return not_created;
        queued.insert(t);
        return ok;
    }
    int queue_disable(void* t) {
        if (!created.count(t)) return not_created;
        queued.erase(t);
        return ok;
    }
    int apply_queued() {
        stops++;
        std::vector<void*> todo(queued.begin(), queued.end());
        for (void* t : todo) {
            if (on.count(t)) { queued.erase(t); continue; }
            int st = write(t);
            if (st != ok) return st;   // MinHook: break, the rest untouched
            queued.erase(t);
            apply_order.push_back(t);
        }
        return ok;
    }
    void remove(void* t) { created.erase(t); on.erase(t); queued.erase(t); }
};

static char t[8];   // targets: t + i

int main() {
    // Outside a batch: at once, one stop per hook (unchanged behaviour, e.g. a plugin turned on later).
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        CHECK(!b.open());
        CHECK(b.hook("a", t + 0, nullptr, nullptr) == FakeLib::ok);
        CHECK(lib.on.count(t + 0) && lib.stops == 1);
        CHECK(b.hook("b", t + 1, nullptr, nullptr) == FakeLib::ok);
        CHECK(lib.stops == 2);
        hook_batch::Result r = b.apply();   // nothing open: nothing done
        CHECK(r.queued == 0 && lib.stops == 2);
    }
    // A batch: nothing written until apply, then all of them under one stop.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        b.begin("gateway");
        void* orig = nullptr;
        for (int i = 0; i < 5; i++) CHECK(b.hook("h", t + i, nullptr, i == 0 ? &orig : nullptr) == FakeLib::ok);
        CHECK(orig == t + 0);              // the trampoline is known at once (callers keep it)
        CHECK(lib.on.empty() && lib.stops == 0);
        hook_batch::Result r = b.apply();
        CHECK(!b.open());
        CHECK(r.batch == "gateway" && r.queued == 5 && r.in == 5 && r.alone == 0 && r.failed == 0);
        CHECK(lib.on.size() == 5);
        CHECK(lib.stops == 1);              // one stop for the whole batch
        CHECK(r.not_at_once.empty());
        // after the batch: at once again
        CHECK(b.hook("later", t + 6, nullptr, nullptr) == FakeLib::ok && lib.on.count(t + 6) && lib.stops == 2);
    }
    // One hook can't be written: MinHook's apply stops there; the rest still go in, each on its own,
    // and only the broken one is reported as not in.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse.insert(t + 1);
        b.begin("Cinder");
        for (int i = 0; i < 4; i++) b.hook(i == 1 ? "broken" : "fine", t + i, nullptr, nullptr);
        hook_batch::Result r = b.apply();
        CHECK(r.apply_status == FakeLib::protect);
        CHECK(r.queued == 4 && r.in == 3 && r.failed == 1);
        CHECK(lib.on.count(t + 0) && !lib.on.count(t + 1) && lib.on.count(t + 2) && lib.on.count(t + 3));
        CHECK(r.alone == 2);               // the two that apply never reached
        bool named = false;
        for (const hook_batch::Outcome& o : r.not_at_once)
            if (!o.alone) named = o.name == "broken" && o.target == t + 1 && o.status == FakeLib::protect;
        CHECK(named);
    }
    // A hook that fails in the batch but goes in when asked again on its own.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse_once.insert(t + 0);
        b.begin("x");
        b.hook("flaky", t + 0, nullptr, nullptr);
        b.hook("fine", t + 1, nullptr, nullptr);
        hook_batch::Result r = b.apply();
        CHECK(r.in == 2 && r.failed == 0 && r.alone == 2 && r.not_in.empty());
        CHECK(lib.on.size() == 2);
    }
    // A caller takes its hook out again before the batch is applied (a later step of its install
    // failed): not a failure, not written.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        b.begin("x");
        b.hook("kept", t + 0, nullptr, nullptr);
        b.hook("dropped", t + 1, nullptr, nullptr);
        lib.remove(t + 1);
        hook_batch::Result r = b.apply();
        CHECK(r.queued == 2 && r.in == 1 && r.removed == 1 && r.failed == 0 && r.not_in == std::vector<void*>{t + 1});
        CHECK(!lib.on.count(t + 1));
    }
    // A create that fails is returned at once and never queued; enable() of a hook made elsewhere
    // (MH_CreateHook by the caller, then cinder_enable_hook) is queued like the others.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        b.begin("x");
        CHECK(b.hook("a", t + 0, nullptr, nullptr) == FakeLib::ok);
        CHECK(b.hook("a again", t + 0, nullptr, nullptr) == FakeLib::already_created);
        lib.create(t + 2, nullptr, nullptr);
        CHECK(b.enable(t + 2) == FakeLib::ok && !lib.on.count(t + 2));
        CHECK(b.enable(t + 3) == FakeLib::not_created);   // never made: not queued
        hook_batch::Result r = b.apply();
        CHECK(r.queued == 2 && r.in == 2 && lib.stops == 1);
    }
    // The order hooks are queued in is the order they are asked in after apply (the log lists them so).
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse.insert(t + 3);
        lib.refuse.insert(t + 1);
        b.begin("x");
        b.hook("third", t + 3, nullptr, nullptr);
        b.hook("first", t + 1, nullptr, nullptr);
        hook_batch::Result r = b.apply();
        CHECK(r.failed == 2 && r.not_at_once.size() == 2);
        CHECK(r.not_at_once[0].name == "third" && r.not_at_once[1].name == "first");
    }
    // A unit (a pair that only works together): when one of it can't be written, the other goes off
    // again; a unit with all of its hooks in, and hooks outside any unit, are not touched.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse.insert(t + 1);
        b.begin("x");
        b.begin_unit();
        b.hook("pair_a", t + 0, nullptr, nullptr);
        b.hook("pair_b", t + 1, nullptr, nullptr);   // can't be written
        b.end_unit();
        b.begin_unit();
        b.hook("other_a", t + 2, nullptr, nullptr);
        b.hook("other_b", t + 3, nullptr, nullptr);
        b.end_unit();
        b.hook("single", t + 4, nullptr, nullptr);
        hook_batch::Result r = b.apply();
        CHECK(r.failed == 1 && r.partners_off == 1 && r.not_in.size() == 2);
        CHECK(!lib.on.count(t + 0) && !lib.on.count(t + 1));   // both or neither
        CHECK(lib.on.count(t + 2) && lib.on.count(t + 3) && lib.on.count(t + 4));
        CHECK(r.in == 3);
        bool told = false;
        for (const hook_batch::Outcome& o : r.not_at_once)
            if (o.partner) told = o.name == "pair_a" && o.target == t + 0 && !o.alone;
        CHECK(told);
    }
    // Nested units are one (the outer one holds), and a unit outside a batch does nothing: each hook
    // goes in at once and its caller sees the result itself.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse.insert(t + 2);
        b.begin("x");
        b.begin_unit();
        b.hook("outer", t + 0, nullptr, nullptr);
        b.begin_unit();
        b.hook("inner", t + 1, nullptr, nullptr);
        b.end_unit();
        b.hook("outer again", t + 2, nullptr, nullptr);   // can't be written
        b.end_unit();
        hook_batch::Result r = b.apply();
        CHECK(r.failed == 1 && r.partners_off == 2 && lib.on.empty());
        b.begin_unit();
        CHECK(b.hook("later", t + 5, nullptr, nullptr) == FakeLib::ok && lib.on.count(t + 5));
        b.end_unit();
    }
    // Another thread while a batch is open (a plugin's own thread): its hook goes in at once and the
    // batch's queue isn't touched. One thread, no loop.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        b.begin("plugins");
        b.hook("start thread", t + 0, nullptr, nullptr);
        lib.create(t + 1, nullptr, nullptr);
        int st = -1;
        bool open_there = true;
        std::thread other([&] { open_there = b.open(); st = b.enable(t + 1); b.begin_unit(); b.end_unit(); });
        other.join();
        CHECK(!open_there);
        CHECK(st == FakeLib::ok && lib.on.count(t + 1));   // in at once
        CHECK(b.open() && !lib.on.count(t + 0));           // still queued here
        hook_batch::Result empty;
        std::thread applier([&] { empty = b.apply(); });   // not the batch's thread: nothing done
        applier.join();
        CHECK(empty.queued == 0 && b.open());
        hook_batch::Result r = b.apply();
        CHECK(r.queued == 1 && r.in == 1 && lib.on.count(t + 0));
    }
    // A hook that couldn't be written is taken off MinHook's queue: the next batch neither stops at it
    // (its hooks would each go in alone, one stop of all threads apiece) nor puts it in later without
    // its partner.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse.insert(t + 0);
        b.begin("first");
        b.begin_unit();
        b.hook("pair_a", t + 0, nullptr, nullptr);
        b.hook("pair_b", t + 1, nullptr, nullptr);
        b.end_unit();
        hook_batch::Result r = b.apply();
        CHECK(r.failed == 1 && r.partners_off == 1 && lib.on.empty());
        CHECK(!lib.queued.count(t + 0));
        // still broken: the next batch is one stop, all of it at once
        int before = lib.stops;
        b.begin("second");
        for (int i = 2; i < 6; i++) b.hook("later", t + i, nullptr, nullptr);
        r = b.apply();
        CHECK(r.queued == 4 && r.in == 4 && r.alone == 0 && r.failed == 0);
        CHECK(lib.stops == before + 1);
        // writable now: a third batch doesn't put the half of the pair in by itself
        lib.refuse.clear();
        b.begin("third");
        b.hook("another", t + 6, nullptr, nullptr);
        r = b.apply();
        CHECK(!lib.on.count(t + 0) && !lib.on.count(t + 1) && lib.on.count(t + 6));
    }
    // A hook of a unit that couldn't even be made (cinder_hook: function missing, create refused) keeps
    // the rest of the unit out too; another unit and a hook outside one aren't touched.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        b.begin("x");
        b.begin_unit();
        b.hook("parse_a", t + 0, nullptr, nullptr);
        b.fail_unit();   // parse_b's function wasn't found
        b.end_unit();
        b.begin_unit();
        b.hook("other", t + 1, nullptr, nullptr);
        b.end_unit();
        b.fail_unit();   // outside a unit: nothing to mark
        b.hook("single", t + 2, nullptr, nullptr);
        hook_batch::Result r = b.apply();
        CHECK(r.partners_off == 1 && r.failed == 0 && !lib.on.count(t + 0) && lib.on.count(t + 1) && lib.on.count(t + 2));
    }
    // when_out: told for a queued hook that didn't go in after all (failed, or off with its unit), not
    // for one that went in, and not outside a batch.
    {
        static int told = 0;
        told = 0;
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        lib.refuse.insert(t + 1);
        b.begin("x");
        b.hook("in", t + 0, nullptr, nullptr);
        b.when_out(t + 0, [] { told += 100; });
        b.begin_unit();
        b.hook("broken", t + 1, nullptr, nullptr);
        b.when_out(t + 1, [] { told += 1; });
        b.hook("partner", t + 2, nullptr, nullptr);
        b.when_out(t + 2, [] { told += 10; });
        b.end_unit();
        b.apply();
        CHECK(told == 11);
        b.hook("later", t + 3, nullptr, nullptr);
        b.when_out(t + 3, [] { told += 1000; });
        CHECK(told == 11 && lib.on.count(t + 3));
    }
    // An empty batch writes nothing and stops nothing.
    {
        FakeLib lib;
        hook_batch::Batch<FakeLib> b(lib);
        b.begin("empty");
        hook_batch::Result r = b.apply();
        CHECK(r.queued == 0 && lib.stops == 0 && r.apply_status == FakeLib::ok);
    }
    std::printf(g_fail ? "hook_batch_test: %d of %d checks failed\n" : "hook_batch_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
