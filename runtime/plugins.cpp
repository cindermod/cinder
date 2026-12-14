#include "plugins.h"

using json = nlohmann::json;

namespace {
PluginOption boolean(const char* key, const char* description, bool def) {
    return {key, OptionType::Boolean, description, def};
}
} // namespace

const std::vector<PluginDef>& cinder_plugins() {
    static const std::vector<PluginDef> plugins = {
        {
            // Modeled on Vencord's MessageLogger; Cinder's version works on gateway frames (msglog.cpp).
            .name = "MessageLogger",
            .description = "Temporarily logs deleted and edited messages",
            .authors = {"Cinder"},
            .options = {
                boolean("showDeleted", "Whether to keep deleted messages in chat, marked as deleted", true),
                boolean("showEdits", "Whether to show the previous text under edited messages", true),
                boolean("ignoreBots", "Whether to ignore messages by bots", false),
                boolean("ignoreSelf", "Whether to ignore messages by yourself", false),
                boolean("logToFile", "Whether to save deleted and edited messages to msglog.jsonl", true),
            },
        },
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
