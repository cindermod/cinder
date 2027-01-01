// core/image_policy.h: which pictures load, which slot they get, and how many downloads there can
// be. The slots here stand in for core/inline_icons.cpp's; the choices are the header's, which it uses.
//   sh test/image_policy_test.sh   (from runtime/)
#include "core/image_policy.h"
#undef NDEBUG
#include <cassert>
#include <cstdio>
#include <vector>

using Time = image_policy::FetchState::Clock::time_point;
using namespace std::chrono_literals;

// Pictures shown by components that cinder/ui.js renders again every second, in simulated time.
struct Sim {
    struct Slot {
        std::string key;
        uint64_t used = 0;
        Time keep_until = (Time::min)();
        image_policy::FetchState fetch;
        bool loaded = false;
    };
    struct Job { int slot; Time end; };
    Slot slots[240];
    uint64_t access = 0;
    image_policy::Downloads limit;
    std::deque<int> waiting;
    std::vector<Job> running;
    std::vector<Time> started;   // every download
    size_t most_at_once = 0;
    bool forgetful = false;      // a mistake put in on purpose: pictures still shown lose their slots
    Time now{};

    // One render of the pictures first..first+n-1: how many of them can be drawn.
    int render(int first, int n) {
        int shown = 0;
        for (int i = first; i < first + n; i++) {
            const std::string key = "picture " + std::to_string(i);
            bool found;
            int s = image_policy::slot_for(slots, key, found, [](const Slot&) { return true; }, now);
            if (s < 0) continue;
            if (!found) { slots[s] = {}; slots[s].key = key; }
            image_policy::touch(slots[s], access, now);
            if (forgetful) slots[s].keep_until = now;
            if (slots[s].fetch.begin(slots[s].loaded, now)) waiting.push_back(s);
            shown += slots[s].loaded;
        }
        return shown;
    }
    // Moves the clock on; a download takes 300 ms.
    void run(std::chrono::milliseconds time) {
        for (const Time end = now + time; now < end; now += 100ms) {
            for (size_t i = running.size(); i-- > 0;) {
                if (running[i].end > now) continue;
                slots[running[i].slot].loaded = true;
                slots[running[i].slot].fetch.finish(true, 200, now);
                limit.done();
                running.erase(running.begin() + (long)i);
            }
            while (!waiting.empty() && limit.start(now)) {
                running.push_back({waiting.front(), now + 300ms});
                waiting.pop_front();
                started.push_back(now);
            }
            most_at_once = running.size() > most_at_once ? running.size() : most_at_once;
        }
    }
    // The most downloads started in any minute.
    size_t busiest_minute() const {
        size_t most = 0;
        for (size_t i = 0, j = 0; j < started.size(); j++) {
            while (started[j] - started[i] >= 1min) i++;
            most = j - i + 1 > most ? j - i + 1 : most;
        }
        return most;
    }
};

// A component with n pictures, open for ten minutes: the downloads in all.
static size_t ten_minutes(int n, bool forgetful = false) {
    Sim sim;
    sim.forgetful = forgetful;
    int shown = 0;
    for (int second = 0; second < 600; second++) { shown = sim.render(0, n); sim.run(1000ms); }
    printf("%d pictures for ten minutes%s: %zu downloads, at most %zu in a minute and %zu at once, %d shown\n", n,
           forgetful ? " (with the slot mistake)" : "", sim.started.size(), sim.busiest_minute(), sim.most_at_once, shown);
    assert(sim.most_at_once <= (size_t)image_policy::Downloads::kAtOnce);
    assert(sim.busiest_minute() <= image_policy::Downloads::kPerMinute);
    if (!forgetful) assert(shown == (n < 240 ? n : 240));
    return sim.started.size();
}

static void floods() {
    // As many as fit: each one once. More than fit: the first 240 once, the others stay blank. Without
    // image_policy::kept, 241 pictures took slots from each other at every render, without an end.
    assert(ten_minutes(10) == 10);
    assert(ten_minutes(240) == 240);
    assert(ten_minutes(241) == 240);
    assert(ten_minutes(500) == 240);
    // That mistake again on purpose: the limit alone still holds, for as long as it goes on.
    const size_t most = 10 * image_policy::Downloads::kPerMinute;
    assert(ten_minutes(241, true) <= most);
    size_t flood = ten_minutes(500, true);
    assert(flood <= most && flood > 1000);   // (so it is the limit that held it)
}

static void blank_rows_recover() {
    // 60 of 300 get no slot. The first component closes: its pictures are let go after `kept`, and the
    // blank ones load at the next renders, once each.
    Sim sim;
    for (int s = 0; s < 120; s++) { sim.render(0, 240); sim.render(240, 60); sim.run(1000ms); }
    assert(sim.render(240, 60) == 0 && sim.started.size() == 240);
    for (int s = 0; s < 40; s++) { sim.render(240, 60); sim.run(1000ms); }
    assert(sim.render(240, 60) == 60 && sim.started.size() == 300);
}

static void the_limit() {
    image_policy::Downloads d;
    Time now{};
    for (int i = 0; i < d.kAtOnce; i++) assert(d.start(now));
    assert(!d.start(now));   // enough at the same time
    d.done();
    assert(d.start(now) && !d.start(now));
    assert(d.minute_full_for(now) == 0s);
    while (d.active()) d.done();
    d.done();                // (one too many does not make room)
    assert(d.active() == 0);
    for (size_t i = d.kAtOnce + 1; i < d.kPerMinute; i++) { now += 10ms; assert(d.start(now)); d.done(); }
    assert(!d.start(now));   // enough in this minute, with none running
    assert(d.minute_full_for(now) > 50s && d.minute_full_for(now) <= 60s);
    assert(d.start(now + d.minute_full_for(now)));
}

// Pictures that are no longer shown give their memory back.
static void giving_back() {
    struct Slot { size_t bytes = 0; uint64_t used = 0; Time keep_until = (Time::min)(); bool free = true; };
    constexpr size_t mb = 1u << 20;
    Slot slots[6];
    uint64_t access = 0;
    std::vector<int> gone;
    const auto look = [&](Time now) {
        gone.clear();
        image_policy::give_back(slots, [](const Slot& s) { return s.free; },
                                [&](Slot& s) { gone.push_back((int)(&s - slots)); s.bytes = 0; }, now);
    };
    Time now{};
    look(now);
    assert(gone.empty());
    // Few: they stay, however long nothing is painted.
    for (int i = 0; i < 4; i++) { slots[i].bytes = 2 * mb; image_policy::touch(slots[i], access, now); }
    look(now + 24h);
    assert(gone.empty());
    // More: the ones not used for `idle` go, and none Phoenix still holds.
    image_policy::few = 0;
    for (int i = 0; i < 4; i++) { slots[i].bytes = mb; image_policy::touch(slots[i], access, now); }
    slots[1].free = false;
    look(now + image_policy::idle);
    assert(gone.empty());
    now += 1min;
    image_policy::touch(slots[2], access, now);
    now += image_policy::idle;
    look(now - 1min + image_policy::kept);
    assert((gone == std::vector<int>{0, 3}));
    look(now - 1min + image_policy::kept);
    assert(gone.empty() && slots[1].bytes == mb && slots[2].bytes == mb);
    // Too much: the longest unused go until it fits, but not what is on the screen.
    slots[1].free = true;
    for (int i : {4, 1, 0, 2, 3, 5}) { now += 10s; slots[i].bytes = 20 * mb; image_policy::touch(slots[i], access, now); }
    now += image_policy::kept;
    look(now);
    assert((gone == std::vector<int>{4, 1, 0}));
    for (int i = 0; i < 6; i++) { slots[i].bytes = 20 * mb; image_policy::touch(slots[i], access, now); }
    look(now);
    assert(gone.empty());
    // ... and stop at `few`.
    image_policy::few = 50 * mb;
    look(now + 1h);
    assert((gone == std::vector<int>{0, 1, 2, 3}));
}

// One redraw for the first picture, then one for all that arrive within `gap`.
static void few_redraws() {
    using Do = image_policy::Redraws::Do;
    image_policy::Redraws r;
    Time now{};
    assert(r.arrived(now) == Do::now);
    now += 10ms;
    assert(r.arrived(now) == Do::later && r.arrived(now) == Do::nothing);
    now += r.gap;
    r.waited(now);
    assert(r.arrived(now + 10ms) == Do::later);
    r.waited(now + 10ms + r.gap);
    assert(r.arrived(now + 1s) == Do::now);
}

int main() {
    floods();
    giving_back();
    few_redraws();
    blank_rows_recover();
    the_limit();
    using namespace image_policy;
    assert(allowed("https://cdn.discordapp.com/avatars/1.png?size=64"));
    assert(allowed("https://media.discordapp.net/a.webp"));
    for (auto s : {"http://cdn.discordapp.com/a", "https://cdn.discordapp.com.example.org/a",
                   "https://cdn.discordapp.com@other.invalid/a", "https://media.discordapp.net:80/a",
                   "https://cdn.discordapp.com/a\\b", "https://cdn.discordapp.com/a\n"}) assert(!allowed(s));
    for (uint32_t id : {1u, 239u, 240u, limit-1}) {
        auto s = encode(id);
        auto p = reinterpret_cast<const uint8_t*>(s.data());
        assert(decode(p, s.size()) == id);
        assert(decode(p, s.size()-1) == 0);
        assert(s.size() == encoded_bytes);
        for (size_t i = 4; i < s.size(); i += session_marker::digit_bytes) {
            assert(s.compare(i, 3, session_marker::separator) == 0);
            char saved = s[i];
            s[i] = 0;
            assert(decode(p, s.size()) == 0);
            s[i] = saved;
        }
        s[2] = 0;
        assert(decode(p, s.size()) == 0);
    }
    // A cached avatar can recover after a 503 without eviction or a new key.
    const auto now = FetchState::Clock::time_point{};
    FetchState fetch;
    assert(fetch.begin(false, now));
    assert(!fetch.begin(false, now + 1s));  // still in flight
    fetch.finish(false, 503, now + 2s);
    assert(!fetch.loading);
    assert(!fetch.begin(false, now + 31s));
    assert(!fetch.may_begin(now + 31s) && fetch.may_begin(now + 32s));
    assert(fetch.begin(false, now + 32s));  // hits did not extend the cooldown
    assert(!fetch.begin(false, now + 32s));
    fetch.finish(true, 200, now + 33s);
    assert(!fetch.begin(true, now + 1h));

    fetch = {};  // the slot was reused
    assert(fetch.begin(false, now));
    fetch.finish(false, 404, now);
    assert(!fetch.begin(false, now + 30s));
    assert(fetch.begin(false, now + 5min));
    fetch.finish(false, 0, now + 5min);
    assert(fetch.begin(false, now + 5min + 30s));

    std::vector<uint8_t> px(40 * 40 * 4, 255);
    assert(solid_disc(px.data(), 40, 40) && !solid_disc(px.data(), 0, 40) && !solid_disc(px.data(), 513, 1) && !solid_disc(nullptr, 40, 40));
    for (int y = 0; y < 40; y++) for (int x = 0; x < 40; x++) if ((x - 19.5) * (x - 19.5) + (y - 19.5) * (y - 19.5) > 400) px[(y * 40 + x) * 4 + 3] = 0;
    assert(solid_disc(px.data(), 40, 40));   // round already: only the corners are empty
    px[(20 * 40 + 20) * 4 + 3] = 100;
    assert(!solid_disc(px.data(), 40, 40));

    struct Slot { int used; bool available; };
    Slot slots[] = {{1, false}, {4, true}, {2, true}};
    auto ready = [](const Slot& s) { return s.available; };
    assert(oldest(slots, ready) == 2);
    slots[2].used = 5;
    assert(oldest(slots, ready) == 1);
    slots[1].available = slots[2].available = false;
    assert(oldest(slots, ready) == -1);
}
