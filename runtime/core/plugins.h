#pragma once
// Plugin registry. Same shape as Vencord's definePlugin + definePluginSettings:
//   { name, description, authors, options: { key: { type, description, default } } }
// so a ported Vencord plugin declares its settings the same way. Values live in
// settings.json under plugins.<name>.<key>; "enabled" is the plugin toggle.
// Each plugin lives in plugins/<name>/ with its definition in index.ts(x), as in Vencord; native
// hooks go in native.cpp next to it (NativePatch below). JS plugins register here at startup.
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

// A plugin's native side (Vencord: a plugin's native.ts). plugins/<name>/native.cpp holds the
// hooks a TSX plugin cannot do from JS (per-frame drawing, per-keystroke work) and registers them:
//     static NativePatch reg{"CharacterCounter", install};
// install() runs once at load, before JS starts; the hooks must check the plugin's enabled flag
// (cinder_plugin_enabled) and settings (cinder_setting) themselves. The plugin's definition and
// settings stay in its index.tsx.
struct NativePatch {
    const char* plugin;
    void (*install)();
    NativePatch(const char* plugin, void (*install)());
};
// Runs every registered NativePatch's install().
void cinder_install_native_patches();

const std::vector<PluginDef>& cinder_plugins();
// Adds a plugin defined at runtime (JS plugins). Only before the settings window starts.
void cinder_register_plugin(const PluginDef& def);
// { "plugins": { "<name>": { "enabled": ..., "<key>": <default>, ... } } }
nlohmann::json cinder_default_settings();
