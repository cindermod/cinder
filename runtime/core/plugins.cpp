#include "core/plugins.h"

using json = nlohmann::json;

PluginOption plugin_bool(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}

// One line per plugin folder under plugins/; each defines plugin_<folder>() in its index.cpp.
const PluginDef& plugin_messageLogger();

const std::vector<PluginDef>& cinder_plugins() {
    static const std::vector<PluginDef> plugins = {
        plugin_messageLogger(),
    };
    return plugins;
}

json cinder_default_settings() {
    json plugins = json::object();
    for (const PluginDef& p : cinder_plugins()) {
        json o = {{"enabled", p.enabledByDefault}};
        for (const PluginOption& opt : p.options) o[opt.key] = opt.def;
        plugins[p.name] = o;
    }
    return {{"plugins", plugins}};
}
