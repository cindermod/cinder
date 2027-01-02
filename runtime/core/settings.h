#pragma once
#include <cmath>
#include <filesystem>
#include <string>
#include "json.hpp"

// %LOCALAPPDATA%\Cinder\settings.json:
// { "plugins": { "<Plugin>": { "enabled": true, "<option>": <value>, ... } } }
// Defaults come from the plugin registry (plugins.h). Re-read automatically when the file changes: on Cinder's writer
// thread, about a second later. After cinder_settings_init nothing that only reads or sets a setting waits for the disk.
// It reads the file on its caller's thread, and leaves what has to be written, the first settings.json or the copy of a
// damaged one, to the writer thread. If Discord ends before that, it is written at exit.
void cinder_settings_init(const std::filesystem::path& path);
// Whether the plugin is on. def counts only until the plugin is known (cinder_settings_know): then a value that is
// missing, or neither true nor false, is the plugin's own default.
bool cinder_plugin_enabled(const char* plugin, bool def);
// Off for as long as this Discord runs, whatever is saved: cinder_plugin_enabled says no from here
// on. The saved choice stays (core/broken.h).
void cinder_plugin_block(const std::string& plugin);
// The same for every plugin that keep says no to, also for one that is only known later (core/safe_mode.h).
void cinder_plugin_block_rest(bool (*keep)(const std::string& plugin));
bool cinder_plugin_blocked(const char* plugin);
// How often the plugin has been switched off since Discord started. The switch alone hides an off and on between two looks at it.
unsigned cinder_plugin_offs(const char* plugin);
bool cinder_setting_bool(const char* plugin, const char* key, bool def);
// The "Development mode" switch in Cinder's settings.
inline bool cinder_dev_mode() { return cinder_setting_bool("Cinder", "developmentMode", false); }
// plugins.<plugin>.<key>, null when unset. One that can't be the option's (text for a switch, a choice that is gone) is
// the option's default instead, or its `unreadable`. Until the plugin is known, and for a key that is no option of it,
// it is what is saved: check the type.
nlohmann::json cinder_setting(const char* plugin, const char* key);
// What is saved, whatever it is: for JavaScript, whose store checks it itself, and to tell "unset" from "can't be read".
nlohmann::json cinder_setting_raw(const char* plugin, const char* key);
// Tells the settings a plugin's options and its default (core/js.cpp, for every plugin). Again: replaces them.
struct PluginDef;
void cinder_settings_know(const PluginDef& def);
// The whole plugins.<plugin> object as it is saved (null when there is none).
nlohmann::json cinder_plugin_settings(const char* plugin);

// Sets plugins.<plugin>.<key>. The in-memory copy changes immediately; settings.json is written
// (temp file + rename) on Cinder's writer thread, never on the caller's. Returns false when there
// is no settings file, saving is paused, the plugin's entry isn't an object or the last write failed.
// While saving is paused the change counts and is written later, except when settings.json is a link: those are only read.
bool cinder_setting_set(const char* plugin, const char* key, const nlohmann::json& value);
// Removes plugins.<plugin> with everything in it.
void cinder_plugin_settings_drop(const char* plugin);
// Waits until every change set so far is in settings.json (also run at exit); false if the write failed.
bool cinder_settings_flush();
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

// Recovery notice with the path to the original settings, or empty when no action is needed.
std::string cinder_settings_warning();
// Whether saving is paused, so that changes stay in memory only: the notice above says why then. (Writes that fail: core/unsaved.h.)
bool cinder_settings_paused();
// Both directions use the same versioned Cinder backup format. Vencord imports are separate.
bool cinder_settings_export(nlohmann::json& out);
bool cinder_settings_export_to(const std::filesystem::path& file);
bool cinder_settings_import(const nlohmann::json& backup);

// Changes whenever the settings do (reload or set); cheap to poll.
unsigned cinder_settings_generation();
