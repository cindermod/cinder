#include "core/plugins.h"

using json = nlohmann::json;

PluginOption plugin_bool(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}

// Plugins still defined in C++ (being moved to index.ts + native.cpp).
const PluginDef& plugin_alwaysExpandRoles();
const PluginDef& plugin_callTimer();
const PluginDef& plugin_characterCounter();
const PluginDef& plugin_dontRoundMyTimestamps();
const PluginDef& plugin_favoriteEmojiFirst();
const PluginDef& plugin_replyTimestamp();
const PluginDef& plugin_showAllMessageButtons();
const PluginDef& plugin_messageLogger();

static std::vector<PluginDef>& registry() {
    static std::vector<PluginDef> plugins = {
        plugin_alwaysExpandRoles(),
        plugin_callTimer(),
        plugin_characterCounter(),
        plugin_dontRoundMyTimestamps(),
        plugin_favoriteEmojiFirst(),
        plugin_replyTimestamp(),
        plugin_showAllMessageButtons(),
        plugin_messageLogger(),
    };
    return plugins;
}

const std::vector<PluginDef>& cinder_plugins() { return registry(); }

static std::vector<const NativePatch*>& native_patches() {
    static std::vector<const NativePatch*> list;   // filled by static constructors, before vp_main
    return list;
}
NativePatch::NativePatch(const char* p, void (*i)()) : plugin(p), install(i) { native_patches().push_back(this); }
void cinder_install_native_patches() {
    for (const NativePatch* n : native_patches()) if (n->install) n->install();
}

void cinder_register_plugin(const PluginDef& def) { registry().push_back(def); }

json cinder_default_settings() {
    json plugins = json::object();
    for (const PluginDef& p : cinder_plugins()) {
        json o = {{"enabled", p.enabledByDefault}};
        for (const PluginOption& opt : p.options) o[opt.key] = opt.def;
        plugins[p.name] = o;
    }
    return {{"plugins", plugins}};
}
