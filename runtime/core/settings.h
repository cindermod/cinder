#pragma once
#include <cmath>
#include <filesystem>
#include <string>
#include "json.hpp"

// %LOCALAPPDATA%\Cinder\settings.json:
// { "plugins": { "<Plugin>": { "enabled": true, "<option>": <value>, ... } } }
// Defaults come from the plugin registry (plugins.h). Re-read automatically when the file changes.
void cinder_settings_init(const std::filesystem::path& path);
bool cinder_plugin_enabled(const char* plugin, bool def);
bool cinder_setting_bool(const char* plugin, const char* key, bool def);
// Raw value of plugins.<plugin>.<key>, null when unset.
nlohmann::json cinder_setting(const char* plugin, const char* key);
// The whole plugins.<plugin> object (null when there is none).
nlohmann::json cinder_plugin_settings(const char* plugin);

// Sets plugins.<plugin>.<key> and writes settings.json at once (temp file + rename).
// The in-memory copy changes immediately; returns false if the file could not be written.
bool cinder_setting_set(const char* plugin, const char* key, const nlohmann::json& value);
inline bool cinder_setting_set_bool(const char* plugin, const char* key, bool value) {
    return cinder_setting_set(plugin, key, nlohmann::json(value));
}
// value is UTF-8.
inline bool cinder_setting_set_string(const char* plugin, const char* key, const std::string& value) {
    return cinder_setting_set(plugin, key, nlohmann::json(value));
}
// Whole numbers are stored as integers (5, not 5.0). NaN/infinity have no JSON form: refused (false).
inline bool cinder_setting_set_number(const char* plugin, const char* key, double value) {
    if (!std::isfinite(value)) return false;
    if (value == std::trunc(value) && std::fabs(value) <= 9007199254740992.0)   // exact as a double: 2^53
        return cinder_setting_set(plugin, key, nlohmann::json((long long)value));
    return cinder_setting_set(plugin, key, nlohmann::json(value));
}

// Changes whenever the settings do (reload or set); cheap to poll.
unsigned cinder_settings_generation();
