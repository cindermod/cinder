#include "core/plugins.h"
#include <string>

#include "core/health.h"
#include "core/log.h"

using json = nlohmann::json;

PluginOption plugin_bool(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}

// Plugins defined natively (none left: plugins are index.ts/tsx, with native code in native.cpp
// registered as a NativePatch). JS plugins are added by cinder_register_plugin.

static std::vector<PluginDef>& registry() {
    static std::vector<PluginDef> plugins;
    return plugins;
}

const std::vector<PluginDef>& cinder_plugins() { return registry(); }

static std::vector<const NativePatch*>& native_patches() {
    static std::vector<const NativePatch*> list;   // filled by static constructors, before vp_main
    return list;
}
NativePatch::NativePatch(const char* p, bool (*i)(), bool portable, const char* feature)
    : plugin(p), install(i), portable(portable), feature(feature) {
    native_patches().push_back(this);
}
static bool g_native_installed = false;
static bool (*g_skip)(const char*) = nullptr;
void cinder_native_patches_skip(bool (*skip)(const char*)) { g_skip = skip; }
std::string cinder_install_native_patches(bool portable_only) {
    std::string waiting;
    for (const NativePatch* n : native_patches()) {
        if (g_skip && g_skip(n->plugin)) continue;
        if (!n->install) continue;
        const bool runs = n->portable || !portable_only, on = runs && n->install();
        cinder_feature((std::string("hook.") + n->plugin).c_str(), on);
        if (n->feature) cinder_feature(n->feature, on);
        if (!runs) waiting += std::string(waiting.empty() ? "" : ", ") + n->plugin;
    }
    if (!waiting.empty()) vp_log("native plugin hooks waiting for a checked build: %s", waiting.c_str());
    if (!portable_only) g_native_installed = true;
    return waiting;
}
// Native helpers reach into Phoenix with the offsets of the build they were written for: they only
// run where the native patches were installed (the checked build).
bool cinder_native_helpers_ready() { return g_native_installed; }

static std::vector<const NativeHelper*>& native_helpers() {
    static std::vector<const NativeHelper*> list;   // filled by static constructors, before vp_main
    return list;
}
NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool portable)
    : plugin(p), name(n), fn(f), portable(portable) {
    native_helpers().push_back(this);
}
const NativeHelper* cinder_native_helper(const std::string& plugin, const std::string& name) {
    for (const NativeHelper* h : native_helpers())
        if (plugin == h->plugin && name == h->name) return h;
    return nullptr;
}
std::vector<std::string> cinder_native_helper_names(const std::string& plugin) {
    std::vector<std::string> names;
    for (const NativeHelper* h : native_helpers())
        if (plugin == h->plugin) names.push_back(h->name);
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
bool cinder_plugin_has_native(const std::string& plugin) {
    for (const NativePatch* n : native_patches())
        if (n->install && plugin == n->plugin) return true;
    for (const NativeHelper* h : native_helpers())
        if (plugin == h->plugin) return true;
    return false;
}
#endif
void cinder_register_plugin(const PluginDef& def) { registry().push_back(def); }
void cinder_plugin_lacks(const std::string& name, const char* off, const char* note) {
    for (PluginDef& p : registry()) if (name == p.name) p.off = off, p.note = note;
}
void cinder_plugin_describe(const std::string& name, const char* description) {
    for (PluginDef& p : registry()) if (name == p.name) p.description = description;
}
void cinder_plugins_reserve(size_t more) { registry().reserve(registry().size() + more); }

json cinder_default_settings() {
    json plugins = json::object();
    for (const PluginDef& p : cinder_plugins()) {
        json o = {{"enabled", p.enabledByDefault}};
        for (const PluginOption& opt : p.options) o[opt.key] = opt.def;
        plugins[p.name] = o;
    }
    return {{"plugins", plugins}};
}
