#include "core/plugins.h"
#include <algorithm>
#include <atomic>
#include <cstring>
#include <string>

#include "core/features.h"
#include "core/log.h"

using json = nlohmann::json;

PluginOption plugin_bool(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}

// Plugins defined natively (none left: plugins are index.ts/tsx, with native code in native.cpp
// registered as a NativePatch). JS plugins are added by cinder_register_plugin.

static constexpr size_t kMostPlugins = 8192;
static std::atomic<PluginDef*> g_plugins[kMostPlugins];
static std::atomic<size_t> g_plugin_count{0};
size_t PluginList::size() const { return g_plugin_count.load(std::memory_order_acquire); }
const PluginDef& PluginList::operator[](size_t i) const { return *g_plugins[i].load(std::memory_order_acquire); }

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
    for (const PluginDef& p : cinder_plugins()) if (plugin == p.name) {
        PluginDef d = p;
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
// (one thread at a time adds and changes plugins: the one that loads them, then the JS thread)
void cinder_register_plugin(const PluginDef& def) {
    const size_t n = g_plugin_count.load();
    if (n == kMostPlugins) return vp_log("plugins: there are too many, the others aren't shown");
    g_plugins[n].store(new PluginDef(def), std::memory_order_release);
    g_plugin_count.store(n + 1, std::memory_order_release);
}
void cinder_plugin_put(const PluginDef& def) {
    for (size_t i = 0; i < cinder_plugins().size(); i++)
        if (!strcmp(cinder_plugins()[i].name, def.name)) return g_plugins[i].store(new PluginDef(def), std::memory_order_release);
    if (!def.gone) cinder_register_plugin(def);
}
void cinder_plugin_lacks(const std::string& name, const char* off, const char* part, const char* note) {
    for (const PluginDef& p : cinder_plugins()) if (name == p.name) {
        PluginDef d = p;
        d.off = off ? off : d.off, d.part = part, d.note = note;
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
