#pragma once
#include <string>

// %LOCALAPPDATA%\Cinder\settings.json:
// { "plugins": { "<Plugin>": { "enabled": true, "<option>": <value>, ... } } }
// Re-read automatically when the file changes.
void cinder_settings_init(const std::wstring& path);
bool cinder_plugin_enabled(const char* plugin, bool def);
bool cinder_setting_bool(const char* plugin, const char* key, bool def);
