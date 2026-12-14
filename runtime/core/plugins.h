#pragma once
// Plugin registry. Same shape as Vencord's definePlugin + definePluginSettings:
//   { name, description, authors, options: { key: { type, description, default } } }
// so a ported Vencord plugin declares its settings the same way. Values live in
// settings.json under plugins.<name>.<key>; "enabled" is the plugin toggle.
// Each plugin lives in plugins/<name>/ with its definition in index.cpp (Vencord: src/plugins/<name>/index.tsx).
#include <vector>
#include "json.hpp"

enum class OptionType { Boolean, String, Number, Select };

struct SelectChoice {
    const char* label;
    nlohmann::json value;
};

struct PluginOption {
    const char* key;
    OptionType type;
    const char* description;
    nlohmann::json def;                     // default value
    std::vector<SelectChoice> choices = {}; // Select only
    bool multiline = false;                 // String only: edited in a multi-line box (Vencord's STRING multiline)
};

struct PluginDef {
    const char* name;
    const char* description;
    std::vector<const char*> authors;
    std::vector<PluginOption> options;
    bool enabledByDefault = true;
    // Vencord's start(): runs once at load, after the core hooks. Register patches here
    // (context menus, gateway handlers); they only take effect while the plugin is enabled.
    void (*start)() = nullptr;
};

PluginOption plugin_bool(const char* key, const char* description, bool def);

const std::vector<PluginDef>& cinder_plugins();
// Adds a plugin defined at runtime (JS plugins). Only before the settings window starts.
void cinder_register_plugin(const PluginDef& def);
// { "plugins": { "<name>": { "enabled": ..., "<key>": <default>, ... } } }
nlohmann::json cinder_default_settings();
