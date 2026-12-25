#pragma once
// Which parts of Cinder work on the Discord that runs, from what putting them in came to: a hook that is in, a function
// that was found. Nothing here is a list of what a platform can do, so a part counts as working as soon as its hook lands.
// js/cinder.js says with it on a plugin's page what does not work (hostInfo().states), core/health.cpp writes it to
// health.json for `cinder --status`.
//
//   cinder_feature_try("text.dmRow", dm_row_install);
//
// While the installer runs, core/symbols.cpp notes the functions it asked for and did not get, and the hooks it put in.
// The feature is on when the installer says so and at least one of its hooks (if it made any) is in; one that returns
// nothing, a plugin's native.cpp, says so with its hooks alone, or with cinder_feature_says where it makes none at start.
// Hooks are written later, in batches (core/hook_batch.h): cinder_features_not_in takes back what didn't go in.
//
// All inline, so that a test of one plugin's native.cpp needs no other file.
#include <algorithm>
#include <cstring>
#include <initializer_list>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

namespace cinder_features {

struct Record {
    bool on = false;
    bool none = false;                   // Cinder has nothing for it on this platform
    std::vector<std::string> gone;       // functions this Discord doesn't have
    std::vector<std::string> unsought;   // functions this platform's patcher doesn't look for
    std::vector<void*> hooks;
};
struct Attempt : Record { int said = -1; };
struct Store {
    std::mutex mu;
    std::map<std::string, Record> features;
    std::set<void*> not_in;              // hooks that were queued and then not written
};
inline Store& store() { static Store* s = new Store; return *s; }   // (never destroyed: health.json's thread reads it)
inline Attempt*& attempt() { static thread_local Attempt* a = nullptr; return a; }

// core/symbols.cpp: a function that isn't there. sought: the patcher looked for it (as far as the map says).
inline void missed(const char* symbol, bool sought) {
    Attempt* a = attempt();
    if (!a) return;
    std::vector<std::string>& to = sought ? a->gone : a->unsought;
    if (std::find(to.begin(), to.end(), symbol) == to.end()) to.push_back(symbol);
}
// core/symbols.cpp: a hook that is in, or queued.
inline void hooked(void* target) {
    if (Attempt* a = attempt()) a->hooks.push_back(target);
}

struct State { std::string state, why; };   // "yes"; "missing": not in this version of Discord; "no": not on this platform yet
inline State state_locked(const Store& s, const Record& r) {
    const bool out = !r.hooks.empty() && std::all_of(r.hooks.begin(), r.hooks.end(), [&](void* h) { return s.not_in.count(h) > 0; });
    if (r.on && !out) return {"yes", ""};
    if (out) return {"missing", "its hook could not be put in"};
    auto list = [](const std::vector<std::string>& names) {
        std::string t;
        for (const std::string& n : names) t += (t.empty() ? "" : ", ") + n;
        return t;
    };
    if (r.none) return {"no", "nothing for it on this platform yet"};
    if (!r.gone.empty()) return {"missing", "not found: " + list(r.gone)};
    if (!r.unsought.empty()) return {"no", "not looked for on this platform: " + list(r.unsought)};
    return {"missing", "not right for this version"};
}
inline std::map<std::string, State> states() {
    Store& s = store();
    std::lock_guard<std::mutex> lk(s.mu);
    std::map<std::string, State> out;
    for (const auto& [id, r] : s.features) out.emplace(id, state_locked(s, r));
    return out;
}

}  // namespace cinder_features

// Runs an installer for these features (ids of js/cinder.js's FEATURES, or "hook.<Plugin>") and keeps what it came to; a
// second call for the same id replaces the first answer. Returns whether it is on, as far as is known before the batch.
template <class F>
bool cinder_feature_try(std::initializer_list<const char*> ids, F&& install) {
    using namespace cinder_features;
    Attempt a;
    bool on;
    {
        struct Running {   // (also when the installer throws)
            Attempt* outer = attempt();
            explicit Running(Attempt* a) { attempt() = a; }
            ~Running() { attempt() = outer; }
        } running(&a);
        if constexpr (std::is_same_v<decltype(install()), bool>) on = install();
        else { install(); on = !a.hooks.empty(); }
    }
    if (a.said >= 0) on = a.said != 0;
    a.on = on;
    Store& s = store();
    std::lock_guard<std::mutex> lk(s.mu);
    for (const char* id : ids) if (id) s.features[id] = a;
    return on;
}
template <class F>
bool cinder_feature_try(const char* id, F&& install) { return cinder_feature_try(std::initializer_list<const char*>{id}, std::forward<F>(install)); }

// Inside an installer that makes no hook at start: whether it can do its work here.
inline void cinder_feature_says(bool on) {
    if (cinder_features::Attempt* a = cinder_features::attempt()) a->said = on;
}
// Inside an installer: this platform has nothing for it yet, whatever version of Discord runs.
inline void cinder_feature_none() {
    if (cinder_features::Attempt* a = cinder_features::attempt()) a->none = true;
}
// core/symbols.cpp, after a batch: hooks that were queued and are not in.
inline void cinder_features_not_in(const std::vector<void*>& targets) {
    cinder_features::Store& s = cinder_features::store();
    std::lock_guard<std::mutex> lk(s.mu);
    s.not_in.insert(targets.begin(), targets.end());
}
// Whether a plugin that can do nothing here loses its switch: only on Linux, elsewhere one that is off already (core/broken.h).
// Never one that Cinder needs.
inline bool cinder_switch_may_go(bool required, bool off_already) {
#ifdef __linux__
    (void)off_already;
    return !required;
#else
    return !required && off_already;
#endif
}
// Whether the hook on this function was queued and then not written (for parts that put in several hooks).
inline bool cinder_hook_not_in(void* target) {
    cinder_features::Store& s = cinder_features::store();
    std::lock_guard<std::mutex> lk(s.mu);
    return s.not_in.count(target) > 0;
}
// Whether every one of these hooks is in, for hooks that only do something together (null: one that wasn't made).
inline bool cinder_hooks_all_in(std::initializer_list<void*> targets) {
    return std::all_of(targets.begin(), targets.end(), [](void* at) { return at && !cinder_hook_not_in(at); });
}
