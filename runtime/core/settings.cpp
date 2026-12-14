#include "core/settings.h"
#include "core/plugins.h"
#include <windows.h>
#include <cstdio>
#include <mutex>

using json = nlohmann::json;

namespace {
std::mutex g_mu;         // guards the cache; readers run on Phoenix's threads, so no disk writes under it
std::mutex g_write_mu;   // serializes cinder_setting_set
std::wstring g_path;
json g_settings = json::object();
FILETIME g_mtime{};
ULONGLONG g_last_check = 0;
unsigned g_generation = 0;

// Atomic replace: readers see either the old or the new file, never a half-written one.
bool write_file(const std::wstring& path, const std::string& s, FILETIME& mtime) {
    std::wstring tmp = path + L".tmp";
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD w = 0;
    bool ok = WriteFile(h, s.data(), (DWORD)s.size(), &w, nullptr) && w == s.size() && FlushFileBuffers(h);
    CloseHandle(h);
    if (!ok || !MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp.c_str());
        return false;
    }
    WIN32_FILE_ATTRIBUTE_DATA a;
    if (GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &a)) mtime = a.ftLastWriteTime;
    return true;
}

std::string serialized() { return g_settings.dump(2) + "\n"; }

void reload_locked(bool force = false) {
    ULONGLONG now = GetTickCount64();
    if (!force && now - g_last_check < 1000) return;   // at most once a second
    g_last_check = now;
    WIN32_FILE_ATTRIBUTE_DATA a;
    if (!GetFileAttributesExW(g_path.c_str(), GetFileExInfoStandard, &a)) {
        if (g_generation == 0) { g_settings = cinder_default_settings(); g_generation++; }   // first run: defaults
        write_file(g_path, serialized(), g_mtime);   // (re)create the file from what we have (rare)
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
    if (!j.is_discarded() && j.is_object()) { g_settings = j; g_generation++; }   // keep the old settings on a bad edit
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
    reload_locked(true);
}

json cinder_setting(const char* name, const char* key) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return nullptr;
    const json* p = plugin(name);
    if (!p) return nullptr;
    auto it = p->find(key);
    return it != p->end() ? *it : json();
}

json cinder_plugin_settings(const char* name) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return nullptr;
    const json* p = plugin(name);
    return p ? *p : json();
}

bool cinder_setting_bool(const char* name, const char* key, bool def) {
    json v = cinder_setting(name, key);
    return v.is_boolean() ? v.get<bool>() : def;
}

bool cinder_plugin_enabled(const char* name, bool def) {
    return cinder_setting_bool(name, "enabled", def);
}

bool cinder_setting_set(const char* name, const char* key, const json& value) {
    std::lock_guard<std::mutex> wl(g_write_mu);
    std::wstring path;
    std::string text;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_path.empty()) return false;
        reload_locked(true);   // start from the file as it is now, so outside edits are kept
        json& plugins = g_settings["plugins"];
        if (!plugins.is_object()) plugins = json::object();
        json& p = plugins[name];
        if (!p.is_object()) p = json::object();
        p[key] = value;   // readers see the change from here on
        g_generation++;
        path = g_path;
        text = serialized();
    }
    FILETIME mtime{};
    if (!write_file(path, text, mtime)) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    g_mtime = mtime;   // our own write is already in the cache; don't re-read it
    return true;
}

unsigned cinder_settings_generation() {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_path.empty()) reload_locked();
    return g_generation;
}
