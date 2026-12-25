// The Discord that Cinder downloaded (install.ps1's phoenix_owned), and what deleting Cinder's local data
// does to it. Included by installer.cpp, inside its namespace (it uses that file's helpers).
//
// The question before an uninstall names that folder when it goes too. This only reads. What stays is decided where
// it is deleted (installer.cpp's is_phoenix): every copy of Discord's app that the question didn't name, at any depth.
namespace kept {

enum Is { kNo, kYes, kUnsure };

// A folder as Windows itself names it: full, links and short names resolved, no backslash at the end.
// Empty: can't tell.
std::wstring real_path(const std::wstring& p) {
    HANDLE h = CreateFileW(p.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::wstring r(GetFinalPathNameByHandleW(h, nullptr, 0, 0), L'\0');
    DWORD n = r.empty() ? 0 : GetFinalPathNameByHandleW(h, r.data(), (DWORD)r.size(), 0);
    CloseHandle(h);
    if (n == 0 || n >= r.size()) return {};
    r.resize(n);
    while (!r.empty() && r.back() == L'\\') r.pop_back();
    return r;
}

bool gone(const std::wstring& p) {
    if (exists(p)) return false;
    DWORD e = GetLastError();
    return e == ERROR_FILE_NOT_FOUND || e == ERROR_PATH_NOT_FOUND;
}

bool full(const std::wstring& p) { return p.size() > 2 && ((p[1] == L':' && (p[2] == L'\\' || p[2] == L'/')) || (p[0] == L'\\' && p[1] == L'\\')); }

// Is `inner` the folder `outer`, or somewhere in it?
Is in(const std::wstring& inner, const std::wstring& outer) {
    if (!full(inner) || !full(outer)) return kUnsure;
    std::wstring i = real_path(inner), o = real_path(outer);
    if (i.empty() || o.empty()) return kUnsure;
    return _wcsnicmp(i.c_str(), o.c_str(), o.size()) == 0 && (i.size() == o.size() || i[o.size()] == L'\\') ? kYes : kNo;
}

struct Discord {
    std::wstring folder;   // empty: none, or none that is still there
    bool known = true;     // false: install.json is there and can't be read
};

// phoenix_owned in install.json's text.
Discord recorded(const std::string& json) {
    const Discord unreadable{L"", false};
    size_t first = json.find_first_not_of("\xEF\xBB\xBF \t\r\n");
    if (first == std::string::npos || json[first] != '{' || json.find('}') == std::string::npos) return unreadable;
    const std::string key = "\"phoenix_owned\"";
    size_t at = json.find(key);
    if (at == std::string::npos) return {};
    at = json.find_first_not_of(" \t\r\n", at + key.size());
    if (at == std::string::npos || json[at] != ':') return unreadable;
    at = json.find_first_not_of(" \t\r\n", at + 1);
    if (at == std::string::npos) return unreadable;
    if (json.compare(at, 4, "null") == 0) return {};
    if (json[at] != '"') return unreadable;
    std::wstring out;
    std::string raw;
    auto flush = [&] {
        if (raw.empty()) return true;
        int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, raw.data(), (int)raw.size(), nullptr, 0);
        if (n <= 0) return false;
        std::wstring w(n, L'\0');
        MultiByteToWideChar(CP_UTF8, 0, raw.data(), (int)raw.size(), w.data(), n);
        out += w;
        raw.clear();
        return true;
    };
    for (at++; at < json.size(); at++) {
        char c = json[at];
        if (c == '"') return flush() ? Discord{out, true} : unreadable;
        if (c != '\\') { raw += c; continue; }
        if (++at >= json.size()) break;
        c = json[at];
        if (c == '\\' || c == '"' || c == '/') { raw += c; continue; }
        if (c != 'u' || at + 4 >= json.size()) break;   // no other escape belongs in a path
        std::string hex = json.substr(at + 1, 4);
        if (hex.find_first_not_of("0123456789abcdefABCDEF") != std::string::npos || !flush()) break;
        out += (wchar_t)std::stoul(hex, nullptr, 16);
        at += 4;
    }
    return unreadable;
}

// Every folder under `dir` with Cinder's marker in it, at any depth. Links are not followed. (raw: "x " is not "x",
// and ".. " is not the folder above.) false: a folder
// couldn't be read. top: `dir` is stable's own folder, where ptb and canary are Cinders of their own.
bool marked(const std::wstring& dir, std::vector<std::wstring>& out, bool top = false) {
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(raw(dir + L"\\*").c_str(), &fd);
    if (h == INVALID_HANDLE_VALUE) return false;
    bool ok = true;
    do {
        std::wstring name = fd.cFileName;
        if (name == L"." || name == L"..") continue;
        const bool folder = fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY;
        if (!folder && !(fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && _wcsicmp(name.c_str(), L".cinder-phoenix") == 0) out.push_back(dir);
        if (top && (_wcsicmp(name.c_str(), L"ptb") == 0 || _wcsicmp(name.c_str(), L"canary") == 0)) continue;
        if (folder && !(fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT))
            ok = marked(dir + L"\\" + name, out) && ok;
    } while (FindNextFileW(h, &fd));
    ok = GetLastError() == ERROR_NO_MORE_FILES && ok;
    FindClose(h);
    return ok;
}

// The one in the folder `home` (Cinder's own).
Discord downloaded(const std::wstring& home) {
    Discord d;
    std::wstring file = home + L"\\install.json";
    if (!gone(file)) {
        HANDLE h = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
        std::string text(1 << 20, '\0');
        DWORD n = 0;
        bool ok = h != INVALID_HANDLE_VALUE && ReadFile(h, text.data(), (DWORD)text.size(), &n, nullptr) && n < text.size();
        if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
        text.resize(ok ? n : 0);
        d = recorded(text);
    }
    if (!d.folder.empty() && full(d.folder) && gone(d.folder)) d.folder.clear();
    std::vector<std::wstring> found;
    if (d.known && d.folder.empty()) marked(home, found, S.channel == 0);   // install.json is gone or doesn't name it
    if (!found.empty()) d.folder = found[0];
    return d;
}

// Whether it goes with the local data in `home`: only the one in `home`\phoenix, the only place that do_uninstall empties,
// where that is certain, Cinder's marker is in it and there is no second one that the question wouldn't name. Never
// when `home` is a link: what it leads to can be Cinder's too and is emptied then, but this one stays and is named.
bool goes(const Discord& d, const std::wstring& home) {
    std::vector<std::wstring> found;
    const std::wstring own = home + L"\\phoenix";
    for (const std::wstring& p : {home, own})
        if (GetFileAttributesW(p.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT) return false;   // (also when it isn't there)
    return d.known && !d.folder.empty() && in(d.folder, own) == kYes && in(own, d.folder) == kYes && marked(home, found, S.channel == 0) &&
           found.size() == 1 && in(found[0], d.folder) == kYes && in(d.folder, found[0]) == kYes;
}

// Whether the one in `home`\phoenix only stands in for Discord's own app (launcher/cinder.py renewed_source). Nothing opens it
// without Cinder, so it goes with every uninstall, also when the settings stay. cfg: launcher.json's text. own: Discord's own app is
// here too.
bool stands_in(const std::wstring& home, const std::string& cfg, bool own) {
    if (!own || !json_string(cfg, "source").empty()) return false;
    size_t from, to;
    if (json_member(cfg, "own_app", &from, &to) && cfg.substr(from, to - from) == "true") return true;
    DWORD mark = GetFileAttributesW((home + L"\\phoenix\\.cinder-renewed").c_str());
    return mark != INVALID_FILE_ATTRIBUTES && !(mark & FILE_ATTRIBUTE_DIRECTORY);
}

}  // namespace kept
