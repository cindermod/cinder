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
};

struct PluginDef {
    const char* name;
    const char* description;
    std::vector<const char*> authors;
    std::vector<PluginOption> options;
    bool enabledByDefault = true;
};

PluginOption plugin_bool(const char* key, const char* description, bool def);

const std::vector<PluginDef>& cinder_plugins();
// { "plugins": { "<name>": { "enabled": ..., "<key>": <default>, ... } } }
nlohmann::json cinder_default_settings();
