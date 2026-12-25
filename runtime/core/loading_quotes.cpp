// LoadingQuotes (core/loading_quotes.h). Phoenix's connecting screen asks loading_tip_text(out, idx)
// for its tip on every render (patcher: sym_loading_tip_text). out is {u64 tag, SmolStr text}, tag
// 0 being plain text; idx picks one of Discord's tips (0..max). The detour answers a pick of its
// own instead: out = {0, SmolStr made by Phoenix's SmolStr::new}, which Phoenix drops as its own.
// The pick is a pure function of idx and a per-process seed: the screen renders many times, and
// the same idx has to keep the same text or it would flicker. With Discord's tips kept
// ("discord": true), some picks fall on Discord's own tips: the original runs for those.
#include <windows.h>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/json_get.h"
#include "core/loading_quotes.h"
#include "core/log.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#ifndef _WIN32
#include <time.h>
#include <unistd.h>
#endif

namespace {

struct Pool {
    std::vector<std::string> quotes;
    bool discord = false;   // Discord's own tips stay in the draw
};

using tip_fn = void*(__fastcall*)(uint8_t* out, uint64_t idx);
tip_fn g_orig = nullptr;
std::atomic<bool> g_on{false};
// The pool the detour reads. A replaced pool is retired, not freed at once: a detour that loaded
// it may still be reading it. g_readers counts detours between entering and finishing with their
// pool; both it and g_pool are seq_cst, so once a setter has swapped g_pool and then sees
// g_readers at 0, no detour holds a retired pool (one entering later loads the new one) and the
// retired pools are freed. Detours take microseconds, so the setter waits up to 0.2 s for that; if
// it never sees 0, the retired pools wait for the next set, and past kMaxRetired the new pool is
// refused instead of piling up.
std::atomic<const Pool*> g_pool{nullptr};
std::atomic<int> g_readers{0};
std::mutex g_set_mu;                    // guards g_retired and the settings write
std::vector<const Pool*> g_retired;
constexpr size_t kMaxRetired = 16;
uint64_t g_seed = 0;
uint64_t g_discord_count = 0;   // Discord's tips: the bound loading_tip_text checks idx against, plus 1
uint64_t g_installed_ms = 0;

constexpr size_t kMaxQuotes = 1000, kMaxQuoteBytes = 1000;

uint64_t mix(uint64_t x) {   // splitmix64's finaliser
    x += 0x9e3779b97f4a7c15ull;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ull;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebull;
    return x ^ (x >> 31);
}

// Whether this process already shows a window: Phoenix's connecting screen is its first, so a
// window up before the hook means its first tips were Discord's (the detour never sees those).
#ifdef _WIN32
bool window_shown() {
    bool shown = false;
    EnumWindows([](HWND w, LPARAM p) -> BOOL {
        DWORD pid = 0;
        GetWindowThreadProcessId(w, &pid);
        if (pid != GetCurrentProcessId() || !IsWindowVisible(w)) return TRUE;
        *(bool*)p = true;
        return FALSE;
    }, (LPARAM)&shown);
    return shown;
}
#endif

// Milliseconds since this process started (0 if unknown).
uint64_t since_start_ms() {
#ifndef _WIN32
    // /proc/self/stat: the 22nd field is the start in ticks since boot; the name in brackets can hold anything
    char buf[1024];
    FILE* f = fopen("/proc/self/stat", "r");
    if (!f) return 0;
    size_t n = fread(buf, 1, sizeof buf - 1, f);
    fclose(f);
    buf[n] = 0;
    const char* p = strrchr(buf, ')');
    for (int field = 2; p && field < 22; field++) p = strchr(p + 1, ' ');
    const long hz = sysconf(_SC_CLK_TCK);
    timespec t{};
    if (!p || hz <= 0 || clock_gettime(CLOCK_BOOTTIME, &t) != 0) return 0;
    const uint64_t t0 = strtoull(p + 1, nullptr, 10) * 1000 / (uint64_t)hz, t1 = (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
    return t1 > t0 ? t1 - t0 : 0;
#else
    FILETIME created, a, b, c, now;
    if (!GetProcessTimes(GetCurrentProcess(), &created, &a, &b, &c)) return 0;
    GetSystemTimeAsFileTime(&now);
    auto ticks = [](const FILETIME& f) { return ((uint64_t)f.dwHighDateTime << 32) | f.dwLowDateTime; };
    uint64_t t0 = ticks(created), t1 = ticks(now);
    return t1 > t0 ? (t1 - t0) / 10000 : 0;
#endif
}

void* __fastcall hook_tip(uint8_t* out, uint64_t idx) {
    static std::atomic<bool> seen{false};
    if (!seen.exchange(true))
        vp_log("loading quotes: first connecting-screen tip at +%llu ms (hook on at +%llu ms)",
               (unsigned long long)since_start_ms(), (unsigned long long)g_installed_ms);
    struct Reader {
        Reader() { g_readers.fetch_add(1); }
        ~Reader() { g_readers.fetch_sub(1); }
    } reading;
    const Pool* p = g_pool.load();
    if (!p || p->quotes.empty()) return g_orig(out, idx);
    uint64_t n = p->quotes.size(), total = n + (p->discord ? g_discord_count : 0);
    uint64_t k = mix(idx ^ g_seed) % total;
    if (k >= n) return g_orig(out, idx);
    const std::string& q = p->quotes[k];
    if (!cinder_smolstr_make(out + 8, q.data(), q.size())) return g_orig(out, idx);
    *(uint64_t*)out = 0;   // tag 0: plain text
    return out;
}

// The pool of the sources in `all` ({"<plugin>": {"quotes": [...], "discord": bool}}). At start
// (`enabled_only`), only those of plugins that are on: the saved list may name one turned off since.
// Frees the retired pools once no detour can hold one (see g_pool). Caller holds g_set_mu.
void reclaim() {
    if (g_retired.empty()) return;
    // Sleep(1) can last a whole timer tick (~15 ms), so the wait is bounded by time, not turns.
    ULONGLONG deadline = GetTickCount64() + 200;
    for (int spin = 0; g_readers.load() != 0; spin++) {
        if (GetTickCount64() >= deadline) return;   // 0.2 s and still busy: leave them for the next set
        Sleep(spin < 20 ? 0 : 1);
    }
    for (const Pool* r : g_retired) delete r;
    g_retired.clear();
}

const Pool* make_pool(const nlohmann::json& all, bool enabled_only) {
    auto* p = new Pool();
    if (!all.is_object()) return p;
    for (auto& [name, src] : all.items()) {
        if (!src.is_object() || (enabled_only && !cinder_plugin_enabled(name.c_str(), false))) continue;
        if (json_bool(src, "discord")) p->discord = true;
        auto q = src.find("quotes");
        if (q == src.end() || !q->is_array()) continue;
        for (auto& s : *q) {
            if (!s.is_string() || p->quotes.size() >= kMaxQuotes) continue;
            std::string t = s.get<std::string>();
            if (!t.empty() && t.size() <= kMaxQuoteBytes) p->quotes.push_back(std::move(t));
        }
    }
    return p;
}

// The bound idx is checked against at the start of loading_tip_text: `cmp rdx, imm8`, on Linux `cmp rsi, imm8`
// (0x39 on 2.0.101321 to 102170: 58 tips). 0 when it is not there (the hook stays off).
uint64_t tip_count(const uint8_t* fn) {
#ifdef _WIN32
    constexpr uint8_t kIdx = 0xFA;
#else
    constexpr uint8_t kIdx = 0xFE;
#endif
    for (int i = 0; i + 4 <= 0x40; i++)
        if (fn[i] == 0x48 && fn[i + 1] == 0x83 && fn[i + 2] == kIdx) return (uint64_t)fn[i + 3] + 1;
    return 0;
}

}  // namespace

void loading_quotes_install() {
    uint8_t* fn = cinder_symbol_opt("loading_tip_text");
    if (!fn) { vp_log("loading quotes: loading_tip_text not in this build's map, off"); return; }
    if (!cinder_smolstr_can_make()) { vp_log("loading quotes: no SmolStr::new on this build, off"); return; }
    g_discord_count = tip_count(fn);
    if (g_discord_count < 8) { vp_log("loading quotes: loading_tip_text does not start as expected, off"); return; }
    g_seed = mix((uint64_t)std::chrono::steady_clock::now().time_since_epoch().count() ^ ((uint64_t)GetCurrentProcessId() << 32));
    g_pool.store(make_pool(cinder_setting("Cinder", "loadingQuotes"), true));
    if (!cinder_hook("loading_tip_text", (void*)&hook_tip, (void**)&g_orig)) return;
    g_installed_ms = since_start_ms();
    g_on = true;
    cinder_hooks_when_out(fn, [] { g_on = false; });
#ifdef _WIN32
    bool late = window_shown();
    vp_log("loading quotes: on at +%llu ms after start, %zu saved quotes, %llu Discord tips; %s",
           (unsigned long long)g_installed_ms, g_pool.load()->quotes.size(), (unsigned long long)g_discord_count,
           late ? "LATE: a Discord window was already up, its first tips were Discord's"
                : "before any Discord window (in time for the first connecting screen)");
#else   // no cheap way to ask X11 or Wayland; the detour logs when the first tip came
    vp_log("loading quotes: on at +%llu ms after start, %zu saved quotes, %llu Discord tips",
           (unsigned long long)g_installed_ms, g_pool.load()->quotes.size(), (unsigned long long)g_discord_count);
#endif
}

bool loading_quotes_set(const std::string& json) {
    nlohmann::json all = nlohmann::json::parse(json, nullptr, false);
    if (all.is_discarded() || !all.is_object()) return false;
    std::lock_guard<std::mutex> lk(g_set_mu);
    if (cinder_setting("Cinder", "loadingQuotes") != all) cinder_setting_set("Cinder", "loadingQuotes", all);
    if (!g_on) return false;
    reclaim();
    if (g_retired.size() >= kMaxRetired) {
        vp_log("loading quotes: %zu old quote lists still possibly in use, new list not applied", g_retired.size());
        return false;
    }
    const Pool* old = g_pool.exchange(make_pool(all, false));
    if (old) g_retired.push_back(old);
    reclaim();
    return true;
}

bool loading_quotes_active() { return g_on; }
