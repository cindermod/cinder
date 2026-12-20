// Experiment overrides (core/experiments.h): the hook on Phoenix's bool experiment evaluator.
//
// eval(ctx, def, key, track_exposure) -> bool (2.0.101989: 0xc2859f0, 241 call sites; see
// phxpatch.sym_experiment_eval_bool). A definition is a static with its name at +0x10/+0x18 (the
// finder only takes an evaluator that the date-named definitions it found this way are passed
// to). The hook calls Phoenix's evaluator, then, only while a plugin on the fixed list
// (core/experiment_override.h) is on, answers that plugin's value for its experiment. Names
// are compared once per static definition (a lock-free cache), and every time for one that is
// not a static (none is passed to this evaluator on 2.0.101989; one on the heap could be freed and
// its address reused).
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <string_view>
#include "MinHook.h"
#include "core/experiment_override.h"
#include "core/experiments.h"
#include "core/log.h"
#include "core/settings.h"
#include "core/symbols.h"

namespace {

using eval_fn = uint8_t(__fastcall*)(void* ctx, void* def, void* key, uint8_t track);
eval_fn g_orig = nullptr;
std::atomic<bool> g_on{false};
expov::Cache g_cache;

// Which listed plugins are on, read again only when the settings change: bit i for kOverrides[i].
std::atomic<unsigned> g_gen{~0u};
std::atomic<uint32_t> g_plugins_on{0};
static_assert(expov::kOverrideCount <= 32, "one bit per override");

uint32_t plugins_on() {
    unsigned g = cinder_settings_generation();
    if (g_gen.load(std::memory_order_acquire) != g) {
        uint32_t bits = 0;
        for (size_t i = 0; i < expov::kOverrideCount; i++)
            if (cinder_plugin_enabled(expov::kOverrides[i].plugin, false)) bits |= 1u << i;
        g_plugins_on.store(bits, std::memory_order_relaxed);
        g_gen.store(g, std::memory_order_release);
    }
    return g_plugins_on.load(std::memory_order_relaxed);
}

std::string_view name_of(const void* def) {
    auto* p = static_cast<const uint8_t*>(def);
    const char* name = *reinterpret_cast<const char* const*>(p + 0x10);
    size_t len = *reinterpret_cast<const size_t*>(p + 0x18);
    if (!name || len == 0 || len > 128) return {};
    return {name, len};
}

bool is_static(const void* def) {
    auto* p = static_cast<const uint8_t*>(def);
    return p >= cinder_exe_base() && p + 0x40 <= cinder_exe_end();
}

uint8_t __fastcall hook_eval(void* ctx, void* def, void* key, uint8_t track) {
    uint8_t r = g_orig(ctx, def, key, track);
    uint32_t on = plugins_on();
    if (!on) return r;   // no listed plugin on: Phoenix's answer, nothing else looked at
    int f = expov::forced(g_cache, def, name_of, is_static, [on](size_t i) { return (on >> i) & 1; });
    if (f < 0) return r;
    static std::atomic<bool> logged{false};
    if (!logged.exchange(true)) {
        std::string_view n = name_of(def);
        vp_log("experiments: %.*s answered %d (was %d; logged once)", int(n.size()), n.data(), f, int(r));
    }
    return uint8_t(f);
}

}  // namespace

bool experiment_overrides_install() {
    static std::atomic<bool> tried{false};
    if (tried.exchange(true)) return g_on.load();
    for (size_t i = 0; i < expov::kOverrideCount; i++)
        if (expov::denied(expov::kOverrides[i].name)) {   // a list entry the denylist covers: none at all
            vp_log("experiments: %s is on the denylist, overrides off", expov::kOverrides[i].name);
            return false;
        }
    if (!cinder_symbol_opt("experiment_eval_bool")) {
        vp_log("experiments: experiment_eval_bool not in this build's map, overrides off");
        return false;
    }
    if (!cinder_hook("experiment_eval_bool", (void*)&hook_eval, (void**)&g_orig)) return false;
    g_on = true;
    vp_log("experiments: on (%zu override(s) on the list)", expov::kOverrideCount);
    return true;
}

bool experiment_overrides_active() { return g_on.load(); }
