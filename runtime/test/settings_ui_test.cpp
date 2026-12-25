// Standalone check of the settings API and the Cinder Settings window (no Phoenix needed).
//   settings_ui_test.exe            open the window
//   settings_ui_test.exe --expand   open it with MessageLogger expanded
//   settings_ui_test.exe --hotkey   open it by pressing Ctrl+Shift+F10 (SendInput)
// Uses settings_ui_test.json next to the exe and runs until the window is closed.
#include "core/plugins.h"
#include "core/settings.h"
#include "ui/settings_ui.h"
#include <windows.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <string>
#include "core/log.h"

void vp_log(const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vprintf(fmt, ap);
    va_end(ap);
    putchar('\n');
    fflush(stdout);
}

// ui/native_page.cpp's: tells whoever listens which option was changed in the window. Here that is said, and counted.
static int told = 0;
void native_page_setting_changed(const std::string& plugin, const std::string& key) {
    told++;
    printf("changed: %s.%s\n", plugin.c_str(), key.c_str());
    fflush(stdout);
}

static int fails = 0;
static void check(bool c, const char* what) { printf("%s %s\n", c ? "ok  " : "FAIL", what); if (!c) fails++; }

static std::string read_file(const wchar_t* path) {
    std::string s;
    if (FILE* f = _wfopen(path, L"rb")) { char b[4096]; size_t n; while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n); fclose(f); }
    return s;
}

static void press_hotkey() {
    INPUT in[6] = {};
    WORD keys[] = {VK_CONTROL, VK_SHIFT, VK_F10};
    for (int i = 0; i < 3; i++) {
        in[i].type = in[5 - i].type = INPUT_KEYBOARD;
        in[i].ki.wVk = in[5 - i].ki.wVk = keys[i];
        in[5 - i].ki.dwFlags = KEYEVENTF_KEYUP;
    }
    SendInput(6, in, sizeof(INPUT));
}

int main(int argc, char** argv) {
    bool expand = argc > 1 && !strcmp(argv[1], "--expand"), hotkey = argc > 1 && !strcmp(argv[1], "--hotkey");
    // Plugins register at runtime (their index.ts); register MessageLogger's definition here.
    static PluginDef ml = {
        .name = "MessageLogger",
        .description = "Temporarily logs deleted and edited messages",
        .authors = {"Cinder"},
        .options = {
            plugin_bool("showDeleted", "Whether to keep deleted messages in chat, marked as deleted", true),
            plugin_bool("showEdits", "Whether to show the previous text under edited messages", true),
            plugin_bool("ignoreBots", "Whether to ignore messages by bots", false),
        },
    };
    cinder_register_plugin(ml);
    const wchar_t* path = L"settings_ui_test.json";
    DeleteFileW(path);
    cinder_settings_init(path);
    cinder_settings_flush();   // (Cinder's writer thread writes it)
    check(read_file(path).find("\"showDeleted\": true") != std::string::npos, "defaults written from the registry");

    unsigned gen = cinder_settings_generation();
    check(cinder_setting_set_bool("MessageLogger", "ignoreBots", true), "set_bool returns true");
    check(cinder_setting_bool("MessageLogger", "ignoreBots", false), "cache updated at once");
    check(cinder_settings_generation() != gen, "generation bumped");
    check(cinder_settings_flush(), "written");   // the file is written on Cinder's writer thread
    auto j = nlohmann::json::parse(read_file(path), nullptr, false);
    check(!j.is_discarded() && j["plugins"]["MessageLogger"]["ignoreBots"] == true && j["plugins"]["MessageLogger"]["showEdits"] == true,
          "file has the change and keeps the rest");
    check(GetFileAttributesW(L"settings_ui_test.json.tmp") == INVALID_FILE_ATTRIBUTES, "no temp file left");

    if (hotkey) { settings_ui_start(); Sleep(500); press_hotkey(); }
    else settings_ui_show(expand ? "MessageLogger" : nullptr);

    HWND w = nullptr;
    for (int i = 0; i < 50 && !(w = FindWindowW(L"CinderSettings", nullptr)); i++) Sleep(100);
    check(w != nullptr, "window opened");
    if (w) printf("hwnd=%p\n", (void*)w);
    fflush(stdout);
    while (w && IsWindow(w)) Sleep(200);   // until closed
    cinder_settings_flush();
    printf("%d options changed in the window\nsettings now: %s\n", told, read_file(path).c_str());
    printf(fails ? "FAIL\n" : "PASS\n");
    return fails ? 1 : 0;
}
