#include "settings.h"
#include <windows.h>
#include <cstdio>
#include <mutex>
#include "json.hpp"

using json = nlohmann::json;

namespace {
std::mutex g_mu;
std::wstring g_path;
json g_settings = json::object();
FILETIME g_mtime{};
ULONGLONG g_last_check = 0;

const char* kDefaults = R"({
  "plugins": {
    "MessageLogger": {
      "enabled": true,
      "showDeleted": true,
      "showEdits": true,
      "ignoreBots": false,
      "ignoreSelf": false,
      "logToFile": true
    }
  }
})";

void reload_locked() {
    ULONGLONG now = GetTickCount64();
    if (now - g_last_check < 1000) return;   // at most once a second
    g_last_check = now;
    WIN32_FILE_ATTRIBUTE_DATA a;
    if (!GetFileAttributesExW(g_path.c_str(), GetFileExInfoStandard, &a)) {
        FILE* f = _wfopen(g_path.c_str(), L"wb");   // first run: write defaults
        if (f) { fwrite(kDefaults, 1, strlen(kDefaults), f); fclose(f); }
        g_settings = json::parse(kDefaults);
        return;
    }
    if (CompareFileTime(&a.ftLastWriteTime, &g_mtime) == 0) return;
    g_mtime = a.ftLastWriteTime;
    FILE* f = _wfopen(g_path.c_str(), L"rb");
    if (!f) return;
    std::string s; char buf[4096]; size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) s.append(buf, n);
    fclose(f);
    json j = json::parse(s, nullptr, false);
    if (!j.is_discarded() && j.is_object()) g_settings = j;   // keep the old settings on a bad edit
}

const json* plugin(const char* name) {
    reload_locked();
    auto p = g_settings.find("plugins");
    if (p == g_settings.end() || !p->is_object()) return nullptr;
    auto it = p->find(name);
    return (it != p->end() && it->is_object()) ? &*it : nullptr;
}
} // namespace

void cinder_settings_init(const std::wstring& path) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_path = path;
    g_last_check = 0;
    reload_locked();
}

bool cinder_setting_bool(const char* name, const char* key, bool def) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return def;
    const json* p = plugin(name);
    if (!p) return def;
    auto it = p->find(key);
    return (it != p->end() && it->is_boolean()) ? it->get<bool>() : def;
}

bool cinder_plugin_enabled(const char* name, bool def) {
    return cinder_setting_bool(name, "enabled", def);
}
