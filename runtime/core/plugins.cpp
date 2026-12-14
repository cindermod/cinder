#include "core/plugins.h"

using json = nlohmann::json;

PluginOption plugin_bool(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}

// One line per plugin folder under plugins/; each defines plugin_<folder>() in its index.cpp.
const PluginDef& plugin_messageLogger();
const PluginDef& plugin_characterCounter();
const PluginDef& plugin_showAllMessageButtons();
const PluginDef& plugin_dontRoundMyTimestamps();
const PluginDef& plugin_alwaysExpandRoles();
const PluginDef& plugin_callTimer();
const PluginDef& plugin_favoriteEmojiFirst();
const PluginDef& plugin_replyTimestamp();
const PluginDef& plugin_forceOwnerCrown();

static std::vector<PluginDef>& registry() {
    static std::vector<PluginDef> plugins = {
        plugin_messageLogger(),
        plugin_characterCounter(),
        plugin_showAllMessageButtons(),
        plugin_dontRoundMyTimestamps(),
        plugin_alwaysExpandRoles(),
        plugin_callTimer(),
        plugin_favoriteEmojiFirst(),
        plugin_replyTimestamp(),
        plugin_forceOwnerCrown(),
    };
    return plugins;
}

const std::vector<PluginDef>& cinder_plugins() { return registry(); }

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
