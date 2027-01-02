// Every inbound gateway dispatch, as JSON text, on its way into Phoenix's parser: counted and
// logged, offered to JS plugins (rewrite, then flux handlers) and MessageLogger. Portable; the
// parser hooks that call it are per system (core/vpcore.cpp, platform/mac/gateway_mac.cpp).
#include "core/gateway_events.h"
#include "core/js.h"
#include "core/kept_frames.h"
#include "core/gateway.h"
#include "core/health.h"
#include "core/platform.h"
#include "core/identify_state.h"
#include "core/ready_watch.h"
#include "plugins/messageLogger/logger.h"
#include <algorithm>
#include <atomic>
#include <cstdio>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <vector>
#include <mutex>
#include <string>
#include <unordered_map>

#include "core/log.h"
#include "core/token_guard.h"

namespace {
std::unordered_map<std::string, unsigned> g_event_counts, g_rewrite_counts;
std::mutex g_events_mu;
KeptFrames g_kept;   // the frames Phoenix got instead of the ones that came

// The event's name; *clear (if given): whether the frame says it plainly (core/token_guard.h).
std::string event_name(const uint8_t* p, size_t len, bool* clear = nullptr) {
    std::string name;
    bool ok = token_guard::event_type({(const char*)p, len}, &name);
    if (clear) *clear = ok;
    return name;
}

thread_local bool g_injecting = false;   // our own injected frame: already final

// The session's start (core/ready_watch.h), when the gateway hooks went in (vpcore.cpp), and what
// the last IDENTIFY asked for (the outgoing hook tells it: cinder_gateway_identify_sent).
ReadyWatch g_watch;
std::atomic<uint64_t> g_hooks_in_ms{0};
std::atomic<bool> g_ready_missed{false}, g_ready_partial{false}, g_recovery_tried{false};
std::atomic<int> g_ask{(int)SessionAsk::unknown};

// A missed or partial READY, the way back: only with CINDER_RECOVER_READY=1 in Discord's environment
// (off; not a setting, so that no plugin can switch it on), at most once per run of Discord. Phoenix is handed an Invalid Session (op 9, d false: not resumable)
// as if Discord had sent it, so it starts a new session with a new IDENTIFY rather than a RESUME
// (a RESUME gets RESUMED and no new READY), and that IDENTIFY passes Cinder's hooks. Nothing is
// sent by Cinder itself and the token isn't touched; costs one more IDENTIFY. It stays off: it
// ends a working session and signs in once more, which nobody asked for, and only Phoenix against a
// pretend Discord was seen to take it. The hooks come before the session instead (core/vpcore.cpp
// session_hooks, early_hooks), so there is nothing to recover from.
void maybe_recover(const char* what) {
    const char* env = getenv("CINDER_RECOVER_READY");
    if (!env || strcmp(env, "1") != 0) {
        vp_log("gateway: no recovery of the %s READY (off; CINDER_RECOVER_READY=1 turns it on)", what);
        return;
    }
    if (g_recovery_tried.exchange(true)) {
        vp_log("gateway: READY %s again, not recovering a second time in this run", what);
        return;
    }
    if (!gateway_can_inject()) {
        vp_log("gateway: can't recover the %s READY: injection is off on this build", what);
        return;
    }
    vp_log("gateway: recovering the %s READY: handing Phoenix an invalid session (op 9, d false), once", what);
    gateway_inject("{\"t\":null,\"s\":null,\"op\":9,\"d\":false}");
}

const char* ask_text(SessionAsk a) {
    switch (a) {
        case SessionAsk::none: return "no IDENTIFY passed the hook: it left before it was in";
        case SessionAsk::cached: return "its IDENTIFY kept Phoenix's cached versions";
        default: return "";
    }
}

void watch_session(const std::string& name, size_t len) {
    ReadyWatch::Change c;
    bool no_initial;
    const SessionAsk ask = (SessionAsk)g_ask.load();
    {
        std::lock_guard<std::mutex> lk(g_events_mu);
        c = g_watch.feed(name, ask);
        no_initial = g_watch.without_initial_guild();
    }
    if (c == ReadyWatch::Change::none) return;
    const uint64_t in = g_hooks_in_ms.load(), now = plat::now_ms();
    char after[64] = "(the hooks' time is unknown)";
    if (in) snprintf(after, sizeof after, "%llu ms after the gateway hooks went in", (unsigned long long)(now - in));
    using C = ReadyWatch::Change;
    if (c == C::seen || c == C::seen_again) {
        g_ready_missed = false;
        g_ready_partial = false;
        vp_log("gateway: READY%s, %zu bytes, %s%s", c == C::seen_again ? " of a new session: the plugins have its data now" : "",
               len, after, c == C::seen && no_initial ? " (no INITIAL_GUILD before it: on 2.0.101989 the hooks may have come between the two)" : "");
        cinder_health("gateway", "READY", true);
    } else if (c == C::partial || c == C::partial_again) {
        g_ready_missed = false;
        g_ready_partial = true;
        vp_log("gateway: READY PARTIAL: %s, so Discord left out what it thinks the client has (%zu bytes, %s); "
               "plugins lack most channels until the next session", ask_text(ask), len, after);
        cinder_health("gateway", "READY", false, "partial: the IDENTIFY wasn't changed to ask for everything");
        maybe_recover("partial");
    } else {
        g_ready_missed = true;
        vp_log("gateway: READY MISSED: Discord's session began before Cinder's gateway hooks (first event seen: %s, "
               "%s); plugins lack its servers, members and roles until the next session", name.c_str(), after);
        cinder_health("gateway", "READY", false, "missed: the session began before the gateway hooks went in");
        maybe_recover("missed");
    }
}

// CINDER_DIAG: time Cinder spends on each frame on Phoenix's gateway thread, per event type.
bool g_diag = false;
struct DiagTime { unsigned n = 0; double total_us = 0, max_us = 0; size_t max_len = 0; };
std::mutex g_diag_mu;
std::unordered_map<std::string, DiagTime> g_diag_times;
double g_diag_step[3];   // js rewrite, js event hand-off, MessageLogger (gateway thread only)
double us_of(std::chrono::steady_clock::duration d) { return std::chrono::duration<double, std::micro>(d).count(); }

// Top-level "s" (dispatch sequence) from the frame header, or -1. Phoenix writes t, s, op, d in
// that order, so it sits in the first few dozen bytes.
long long frame_seq(const uint8_t* p, size_t len) {
    const char key[] = "\"s\":";
    size_t lim = len < 96 ? len : 96;
    const uint8_t* k = nullptr;
    for (size_t i = 0; i + sizeof key - 1 <= lim; i++)
        if (memcmp(p + i, key, sizeof key - 1) == 0) { k = p + i; break; }
    if (!k) return -1;
    long long v = 0; bool any = false;
    for (const uint8_t* q = k + sizeof key - 1; q < p + lim && *q >= '0' && *q <= '9'; q++) { v = v * 10 + (*q - '0'); any = true; }
    return any ? v : -1;
}

// Tells one frame's text from another's, but for a new login token in it, which isn't read. Only kept for the frame
// before, never logged. False when the frame isn't clear.
bool frame_hash(const uint8_t* ptr, size_t len, uint64_t* hash) {
    std::vector<std::string_view> pieces;
    if (!token_guard::without_token({(const char*)ptr, len}, &pieces)) return false;
    uint64_t h = 0, w;
    auto mix = [&h](uint64_t v) { h = (h ^ v) * 0x9E3779B97F4A7C15ull; h ^= h >> 32; };
    for (std::string_view s : pieces) {
        mix(s.size());
        for (; s.size() >= sizeof w; s.remove_prefix(sizeof w)) { memcpy(&w, s.data(), sizeof w); mix(w); }
        w = 0;
        if (!s.empty()) memcpy(&w, s.data(), s.size());
        mix(w);
    }
    *hash = h;
    return true;
}

const std::string* on_frame_once(const uint8_t* ptr, size_t len, bool* ready) {
    bool clear = false;
    std::string name = event_name(ptr, len, &clear);
    *ready = name == "READY";
    watch_session(name, len);
    unsigned n;
    { std::lock_guard<std::mutex> lk(g_events_mu); n = ++g_event_counts[name]; }
    if (n <= 3 || (n & (n - 1)) == 0)  // first few, then powers of two
        vp_log("gateway: %s #%u (%zu bytes)", name.c_str(), n, len);
    auto t0 = std::chrono::steady_clock::now();
    // What Phoenix gets and what JavaScript gets are two texts where Phoenix's has something in it that
    // isn't for plugins: shown is that event as they may see it, "" where the two are one.
    std::string js, shown;
    EventAccounts arrived;
    if (clear) js = cinder_js_gateway_rewrite(name, ptr, len, &shown, &arrived);
    if (!js.empty()) {
        ptr = (const uint8_t*)js.data(); len = js.size();
        name = event_name(ptr, len);
    }
    auto t1 = std::chrono::steady_clock::now();
    if (!shown.empty()) cinder_js_gateway_event(name, (const uint8_t*)shown.data(), shown.size(), arrived);
    else if (clear) cinder_js_gateway_event(name, ptr, len, arrived);
    auto t2 = std::chrono::steady_clock::now();
    std::string repl = msglog_on_event(name, ptr, len);
    if (g_diag) {
        g_diag_step[0] += us_of(t1 - t0); g_diag_step[1] += us_of(t2 - t1);
        g_diag_step[2] += us_of(std::chrono::steady_clock::now() - t2);
    }
    if (repl.empty()) repl = std::move(js);
    if (repl.empty()) return nullptr;
    // Logged like the events (first few, then powers of two): vp_log writes and flushes the log
    // file, and MessageLogger rewrites every edit and delete it sees.
    { std::lock_guard<std::mutex> lk(g_events_mu); n = ++g_rewrite_counts[name]; }
    if (n <= 3 || (n & (n - 1)) == 0) vp_log("rewrite: %s -> %zu bytes (#%u)", name.c_str(), repl.size(), n);
    return cinder_gateway_keep(std::move(repl));
}

// Phoenix checks a frame twice when the buffer it was unpacked into is over 1 MiB (on Linux through two from_utf8 sites):
// the same dispatch again (the same text but for a new login token) is not handed to plugins a second time but gets
// the same answer, so a rewrite applies to whichever parse Phoenix keeps. The parsers don't say which
// connection a frame came over: two accounts' READYs can have the same number and size, not the same text.
// The second check comes right after the first, but for READY: Phoenix checks that one again only when it needs the whole text
// once more (the connection ends before it is done with READY, or a part can't be read), after READY_SUPPLEMENTAL and maybe in
// another thread. So the last few READYs are remembered too: one that counted twice was one without a login, and plugins
// couldn't change anything until the old connection was forgotten. Only READYs: each has a session of its own in it, while two
// sign-ins can bring the same READY_SUPPLEMENTAL.
struct SeenFrame { long long seq = -1; size_t len = 0; uint64_t hash = 0; const std::string* answer = nullptr; uint64_t at = 0; };

const std::string* on_frame(const uint8_t* ptr, size_t len) {
    if (g_injecting) return nullptr;   // our own frame: already in its final form
    static std::mutex mu;
    static SeenFrame last, readys[4];
    static size_t next_ready = 0;
    long long seq = frame_seq(ptr, len);
    uint64_t hash = 0;
    if (seq > 0 && !frame_hash(ptr, len, &hash)) seq = -1;
    if (seq > 0) {
        std::lock_guard<std::mutex> lk(mu);
        auto same = [&](const SeenFrame& f) {
            return seq == f.seq && len == f.len && hash == f.hash && (!f.answer || g_kept.again(f.answer, f.at, plat::now_ms()));
        };
        if (same(last)) return last.answer;
        for (const SeenFrame& f : readys) if (same(f)) return f.answer;
    }
    g_kept.forget(plat::now_ms());
    const std::string* r;
    bool ready = false;
    if (g_diag) {
        auto t0 = std::chrono::steady_clock::now();
        r = on_frame_once(ptr, len, &ready);
        double us = us_of(std::chrono::steady_clock::now() - t0);
        std::lock_guard<std::mutex> lk(g_diag_mu);
        DiagTime& t = g_diag_times[event_name(ptr, len)];
        t.n++; t.total_us += us;
        if (us > t.max_us) { t.max_us = us; t.max_len = len; }
    } else {
        r = on_frame_once(ptr, len, &ready);
    }
    if (seq > 0) {
        std::lock_guard<std::mutex> lk(mu);
        last = {seq, len, hash, r, plat::now_ms()};
        if (ready) readys[next_ready++ % std::size(readys)] = last;
    }
    return r;
}
}  // namespace

std::string cinder_gateway_event_name(const uint8_t* p, size_t len) { return event_name(p, len); }
const std::string* cinder_gateway_frame(const uint8_t* ptr, size_t len) { return on_frame(ptr, len); }
void cinder_gateway_set_injecting(bool on) { g_injecting = on; }
void cinder_gateway_hooks_in(uint64_t now_ms) {
    uint64_t none = 0;
    g_hooks_in_ms.compare_exchange_strong(none, now_ms);
}
bool cinder_gateway_ready_missed() { return g_ready_missed; }
bool cinder_gateway_ready_partial() { return g_ready_partial; }
void cinder_gateway_identify_watched() {
    int unknown = (int)SessionAsk::unknown;
    g_ask.compare_exchange_strong(unknown, (int)SessionAsk::none);
}
void cinder_gateway_identify_sent(const uint8_t* text, size_t len) {
    const SessionAsk a = identify_asks({(const char*)text, len});
    g_ask = (int)a;
    const uint64_t in = g_hooks_in_ms.load(), now = plat::now_ms();
    vp_log("gateway out: IDENTIFY %s, %llu ms after the gateway hooks went in", a == SessionAsk::all ? "asks for everything" : "keeps the cached versions",
           (unsigned long long)(in ? now - in : 0));
}
const std::string* cinder_gateway_keep(std::string frame) {
    return g_kept.keep(std::move(frame), plat::now_ms());
}

void cinder_gateway_diag(bool on) { g_diag = on; }
void cinder_gateway_diag_report() {
    std::lock_guard<std::mutex> lk(g_diag_mu);
    std::vector<std::pair<std::string, DiagTime>> v(g_diag_times.begin(), g_diag_times.end());
    std::sort(v.begin(), v.end(), [](auto& a, auto& b) { return a.second.total_us > b.second.total_us; });
    double all = 0; unsigned n = 0;
    for (auto& [k, t] : v) { all += t.total_us; n += t.n; }
    vp_log("diag: time in Cinder on the gateway thread: %u frames, %.1f ms total (js rewrite %.1f, js hand-off %.1f, "
           "MessageLogger %.1f ms)", n, all / 1000, g_diag_step[0] / 1000, g_diag_step[1] / 1000, g_diag_step[2] / 1000);
    vp_log("diag:   %zu rewritten frame(s) kept, %.1f MB", g_kept.count(), (double)g_kept.bytes() / 1e6);
    unsigned waits = 0, skipped = 0;
    double wait_max = 0, ready_max = 0;
    cinder_js_gateway_wait_stats(&waits, &wait_max, &ready_max, &skipped);
    vp_log("diag:   js lock: %u rewrite(s) waited, longest %.2f ms (READY %.2f ms); %u passed on unchanged since start",
           waits, wait_max, ready_max, skipped);
    for (size_t i = 0; i < v.size() && i < 8; i++)
        vp_log("diag:   %-28s n=%-5u total %8.2f ms  avg %7.1f us  max %8.1f us (%zu bytes)", v[i].first.c_str(),
               v[i].second.n, v[i].second.total_us / 1000, v[i].second.total_us / v[i].second.n, v[i].second.max_us,
               v[i].second.max_len);
}
