// OverrideForumDefaults: a forum's default layout and sort order are the plugin's settings, as
// Vencord's patch of the channel record's getDefaultLayout() / getDefaultSortOrder().
//
// Phoenix (2.0.101989), both (store, channel_id), found by phxpatch._forum_defaults:
//   - forum_default_layout (0xcd90610) -> u8: 2 (gallery) for media channels and channels with the
//     flag 0x400000, else the channel's default_forum_layout when it is 1 or 2, else 1 (list);
//   - forum_default_sort (0xcd919f0) -> bool: 1 (date posted) for the same flag, else the
//     channel's default_sort_order (0 recently active).
// The forum view's state starts from them (your own choice in "Sort & View" changes that state
// afterwards, so it still works), and so do the post list query and the add-media dialog. The
// channel settings page reads the channel's fields instead: the server's setting is shown and
// saved as it is. While the plugin is on the getters return its settings, media channels included
// (Vencord returns before Discord's own checks); off, Phoenix's.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

using u64 = uint64_t;
using getter_t = u64(__fastcall*)(u64, u64, u64, u64);
getter_t g_layout_orig = nullptr, g_sort_orig = nullptr;

constexpr const char* kPlugin = "OverrideForumDefaults";

// The settings as Phoenix's getters answer them: layout 1 list / 2 gallery, sort 0 recently
// active / 1 date posted. Unset or anything else: Vencord's defaults (list, recently active).
// Re-read only when the settings change (the getters run while forums are drawn).
std::atomic<unsigned> g_gen{~0u};
std::atomic<uint8_t> g_layout{1}, g_sort{0};

int whole(const nlohmann::json& v, int def) {
    return v.is_number_integer() ? (int)v.get<long long>() : def;
}

void refresh() {
    unsigned gen = cinder_settings_generation();
    if (g_gen.load(std::memory_order_acquire) == gen) return;
    int layout = whole(cinder_setting(kPlugin, "defaultLayout"), 1);
    int sort = whole(cinder_setting(kPlugin, "defaultSortOrder"), 0);
    g_layout.store(layout == 2 ? 2 : 1, std::memory_order_relaxed);
    g_sort.store(sort == 1 ? 1 : 0, std::memory_order_relaxed);
    g_gen.store(gen, std::memory_order_release);
}

bool enabled() { return cinder_plugin_enabled(kPlugin, false); }

u64 __fastcall layout_hook(u64 store, u64 channel, u64 a3, u64 a4) {
    if (!enabled()) return g_layout_orig(store, channel, a3, a4);
    refresh();
    return g_layout.load(std::memory_order_relaxed);
}

u64 __fastcall sort_hook(u64 store, u64 channel, u64 a3, u64 a4) {
    if (!enabled()) return g_sort_orig(store, channel, a3, a4);
    refresh();
    return g_sort.load(std::memory_order_relaxed);
}

void start() {
    uint8_t* layout = cinder_symbol_opt("forum_default_layout");
    uint8_t* sort = cinder_symbol_opt("forum_default_sort");
    if (!layout || !sort) { vp_log("OverrideForumDefaults: forum default getters not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(layout, (void*)&layout_hook, (void**)&g_layout_orig);
    if (st == MH_OK) st = MH_CreateHook(sort, (void*)&sort_hook, (void**)&g_sort_orig);
    if (st == MH_OK) st = MH_EnableHook(layout);
    if (st == MH_OK) st = MH_EnableHook(sort);
    vp_log("OverrideForumDefaults: hooks %s", MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Not portable yet: only compared on 2.0.101989 (the getters' arguments and return values are all
// it uses, but no other build was checked).
static NativePatch reg{"OverrideForumDefaults", start, false};
