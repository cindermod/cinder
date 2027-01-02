#include "core/plugins.h"
#include <algorithm>
#include <mutex>
#include <cstring>
#include <string>
#include <unordered_set>
#include <utility>

#include "core/features.h"
#include "core/log.h"

using json = nlohmann::json;

PluginOption plugin_bool(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}

// Plugins defined natively (none left: plugins are index.ts/tsx, with native code in native.cpp
// registered as a NativePatch). JS plugins are added by cinder_register_plugin.

static constexpr size_t kMostPlugins = 8192;
namespace {
// One writer registers the plugins at startup, then the JS thread replaces
// individual records. Copy the pointer list only on the first read after a
// change. No lock is held while a page is drawn or a callback runs.
struct PluginRegistry {
    std::mutex mutex;
    uint64_t revision = 0;
    PluginList::Records slots;
    std::unordered_set<std::string> text;
    std::shared_ptr<const PluginList::Records> view;
};
PluginRegistry& registry() {
    // Background work may still read the current list during process exit.
    static auto* const instance = new PluginRegistry;
    return *instance;
}
// Setters run in batches during startup. Reading one record here must not
// build and discard the whole page snapshot for every status change.
PluginList::Record named_definition(const std::string& name) {
    auto& r = registry();
    std::lock_guard lock(r.mutex);
    for (const auto& entry : r.slots) if (name == entry->name) return entry;
    return nullptr;
}
}

const char* cinder_plugin_text(const std::string& s) {
    auto& r = registry();
    std::lock_guard lock(r.mutex);
    // Rehashing preserves references. Strings are never modified or erased.
    return r.text.insert(s).first->c_str();
}

PluginList::PluginList() {
    auto& r = registry();
    std::lock_guard lock(r.mutex);
    if (!r.view) r.view = std::make_shared<const Records>(r.slots);
    rows = r.view;
}

static std::vector<const NativePatch*>& native_patches() {
    static std::vector<const NativePatch*>& list = *new std::vector<const NativePatch*>;   // filled by static constructors, before vp_main; never destroyed
    return list;
}
NativePatch::NativePatch(const char* p, NativeInstallFn i, bool portable, const char* feature)
    : plugin(p), install(std::move(i)), portable(portable), feature(feature) {
    native_patches().push_back(this);
}
static std::vector<const NativeHelper*>& native_helpers() {
    static std::vector<const NativeHelper*>& list = *new std::vector<const NativeHelper*>;   // filled by static constructors, before vp_main
    return list;
}
// The user's own plugin of this name brought its native side along, so Cinder's stays out.
static bool replaced(const std::string& plugin) {
    return std::any_of(native_patches().begin(), native_patches().end(), [&](const NativePatch* n) { return n->users && plugin == n->plugin; }) ||
           std::any_of(native_helpers().begin(), native_helpers().end(), [&](const NativeHelper* h) { return h->users && plugin == h->plugin; });
}
static bool g_native_installed = false;
static bool (*g_skip)(const char*) = nullptr;
void cinder_native_patches_skip(bool (*skip)(const char*)) { g_skip = skip; }
std::string cinder_install_native_patches(bool portable_only) {
    std::string waiting;
    for (const NativePatch* n : native_patches()) {
        if (g_skip && g_skip(n->plugin)) continue;
        if (!n->install || (!n->users && replaced(n->plugin))) continue;
        const bool runs = n->portable || !portable_only;
        const std::string hook = std::string("hook.") + n->plugin;
        cinder_feature_try({hook.c_str(), n->feature}, [&] { if (runs) n->install(); });
        if (!runs) waiting += std::string(waiting.empty() ? "" : ", ") + n->plugin;
    }
    // A plugin whose native side is all helpers (oneko) needs nothing of Discord's at start.
    for (const NativeHelper* h : native_helpers()) {
        const bool patched = std::any_of(native_patches().begin(), native_patches().end(), [&](const NativePatch* n) { return !strcmp(n->plugin, h->plugin); });
        if (!patched) cinder_feature_try((std::string("hook.") + h->plugin).c_str(), [&] { return h->portable || !portable_only; });
    }
    if (!waiting.empty()) vp_log("native plugin hooks waiting for a checked build: %s", waiting.c_str());
    if (!portable_only) g_native_installed = true;
    return waiting;
}
// Native helpers reach into Phoenix with the offsets of the build they were written for: they only
// run where the native patches were installed (the checked build).
bool cinder_native_helpers_ready() { return g_native_installed; }

NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool portable)
    : plugin(p), name(n), fn(std::move(f)), portable(portable) {
    native_helpers().push_back(this);
}
const NativeHelper* cinder_native_helper(const std::string& plugin, const std::string& name) {
    for (const NativeHelper* h : native_helpers())
        if (plugin == h->plugin && name == h->name && (h->users || !replaced(plugin))) return h;
    return nullptr;
}
std::vector<std::string> cinder_native_helper_names(const std::string& plugin) {
    std::vector<std::string> names;
    for (const NativeHelper* h : native_helpers())
        if (plugin == h->plugin && (h->users || !replaced(plugin))) names.push_back(h->name);
    return names;
}

#if defined(_M_ARM64)   // only the ARM64 build uses these: the x64 objects stay as they were
void cinder_log_native_patches_skipped(const char* why) {
    std::string names;
    for (const NativePatch* n : native_patches())
        if (n->install) names += std::string(names.empty() ? "" : ", ") + n->plugin;
    std::string helpers;
    for (const NativeHelper* h : native_helpers())
        if (helpers.find(h->plugin) == std::string::npos) helpers += std::string(helpers.empty() ? "" : ", ") + h->plugin;
    vp_log("native plugin code off (%s): patches of %s; helpers of %s", why, names.empty() ? "none" : names.c_str(),
           helpers.empty() ? "none" : helpers.c_str());
}
void cinder_plugin_set_arm64_off(const std::string& plugin, const char* why) {
    if (const auto current = named_definition(plugin)) {
        PluginDef d = *current;
        d.arm64_off = why;
        return cinder_plugin_put(d);
    }
}
bool cinder_plugin_has_native(const std::string& plugin) {
    for (const NativePatch* n : native_patches())
        if (n->install && plugin == n->plugin) return true;
    for (const NativeHelper* h : native_helpers())
        if (plugin == h->plugin) return true;
    return false;
}
#endif
static void put_definition(const PluginDef& def, bool replace) {
    auto record = std::make_shared<PluginDef>(def);
    auto& r = registry();
    // Release retired records outside the lock. Other readers keep their own
    // references to the original list or to an individual definition.
    std::shared_ptr<const PluginList::Records> previous;
    PluginList::Record retired;
    {
        std::lock_guard lock(r.mutex);
        record->revision = ++r.revision;
        if (replace) {
            for (auto& slot : r.slots) {
                if (strcmp(slot->name, def.name) != 0) continue;
                retired = std::move(slot);
                slot = std::move(record);
                previous = std::move(r.view);
                return;
            }
            if (def.gone) return;
        }
        if (r.slots.size() < kMostPlugins) {
            r.slots.push_back(std::move(record));
            previous = std::move(r.view);
            return;
        }
    }
    vp_log("plugins: there are too many, the others aren't shown");
}
void cinder_register_plugin(const PluginDef& def) { put_definition(def, false); }
void cinder_plugin_put(const PluginDef& def) { put_definition(def, true); }
uint64_t cinder_plugins_generation() {
    auto& r = registry();
    std::lock_guard lock(r.mutex);
    return r.revision;
}
void cinder_plugin_lacks(const std::string& name, const char* off, const char* part, const char* note) {
    if (const auto current = named_definition(name)) {
        PluginDef d = *current;
        d.off = off ? off : d.off, d.part = part, d.note = note;
        return cinder_plugin_put(d);
    }
}
void cinder_plugin_state(const std::string& name, const char* text) {
    if (const auto current = named_definition(name)) {
        PluginDef d = *current;
        d.state = text;
        return cinder_plugin_put(d);
    }
}

json cinder_default_settings() {
    json plugins = json::object();
    for (const PluginDef& p : cinder_plugins()) {
        if (p.gone) continue;
        json o = {{"enabled", p.enabledByDefault}};
        for (const PluginOption& opt : p.options) o[opt.key] = opt.def;
        plugins[p.name] = o;
    }
    return {{"plugins", plugins}};
}
