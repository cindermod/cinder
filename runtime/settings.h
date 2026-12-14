#pragma once
#include <string>
#include "json.hpp"

// %LOCALAPPDATA%\Cinder\settings.json:
// { "plugins": { "<Plugin>": { "enabled": true, "<option>": <value>, ... } } }
// Defaults come from the plugin registry (plugins.h). Re-read automatically when the file changes.
void cinder_settings_init(const std::wstring& path);
bool cinder_plugin_enabled(const char* plugin, bool def);
bool cinder_setting_bool(const char* plugin, const char* key, bool def);
// Raw value of plugins.<plugin>.<key>, null when unset.
nlohmann::json cinder_setting(const char* plugin, const char* key);

// Sets plugins.<plugin>.<key> and writes settings.json at once (temp file + MoveFileExW).
// The in-memory copy changes immediately; returns false if the file could not be written.
bool cinder_setting_set(const char* plugin, const char* key, const nlohmann::json& value);
inline bool cinder_setting_set_bool(const char* plugin, const char* key, bool value) {
    return cinder_setting_set(plugin, key, nlohmann::json(value));
}

// Changes whenever the settings do (reload or set); cheap to poll.
unsigned cinder_settings_generation();
