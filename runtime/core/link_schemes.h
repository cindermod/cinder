#pragma once
// Links Cinder may hand to the OS (ShellExecute, xdg-open, NSWorkspace), which would also run
// programs, open local files or start dangerous protocol handlers (ms-msdt:, search-ms:, file:).
// Only these schemes, as in Vencord's openExternal (ALLOWED_PROTOCOLS). Used for a plugin's
// replacement link (core/links.cpp, platform/linux/link_spawn.h) and __native.openUrl (core/js.cpp).
#include <cstring>
#include <string>

inline bool cinder_allowed_link(const std::string& u) {
    static const char* kSchemes[] = {
        "https://", "http://", "spotify:", "steam://", "com.epicgames.launcher://", "tidal://", "itunes://",
    };
    for (unsigned char c : u) if (c < 0x20 || c == '"') return false;   // no control chars or quote tricks
    for (const char* sch : kSchemes) {
        size_t n = strlen(sch);
        if (u.size() <= n) continue;
        bool same = true;
        for (size_t i = 0; i < n && same; i++) {
            char a = u[i], b = sch[i];
            if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
            same = a == b;
        }
        if (same) return true;
    }
    return false;
}
