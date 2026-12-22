// Which Phoenix CinderInstaller.exe uses, and what it tells the launcher about it (installer.cpp
// find_phoenix, remember_phoenix, restore_url_handler). Temp folders, and HKCU redirected to a key of
// its own: nothing is installed and the real Cinder and Discord are not looked at.
//   installer\tests\phoenix_test.cmd
#define wWinMain installer_main
#include "../installer.cpp"
#undef wWinMain
#include <cstdio>

int fails = 0;
void check(const char* name, const std::wstring& got, const std::wstring& want) {
    bool ok = got == want;
    printf("%s: %s\n", ok ? "PASS" : "FAIL", name);
    if (!ok) { fails++; printf("   got  %ls\n   want %ls\n", got.c_str(), want.c_str()); }
}

std::wstring g_top;
void put(const std::wstring& path, const std::string& text = "x") {
    std::wstring p = g_top + L"\\" + path;
    make_dirs(p.substr(0, p.find_last_of(L'\\')));
    write_file(p, (const uint8_t*)text.data(), text.size());
}
std::string quoted(const std::wstring& path) {   // as JSON has a path
    std::string r = "\"";
    for (wchar_t c : path) { if (c == L'\\') r += '\\'; r += (char)c; }
    return r + "\"";
}
std::wstring config() { return widen(read_text(launcher_json(S.channel))); }
std::wstring source() { return json_string(read_text(launcher_json(S.channel)), "source"); }

// a fresh PC: Discord's own Phoenix, Cinder's copy, launcher.json
void pc(const char* discords, const char* cinders, const std::string* config, int ch = 0) {
    remove_tree(g_top);
    make_dirs(g_top);
    S.channel = ch;
    const std::wstring exe = kDiscordExe[ch], home = ch ? std::wstring(L"Cinder\\") + kChannelId[ch] : L"Cinder";
    if (discords) put(std::wstring(kDiscordDir[ch]) + L"\\phoenix-" + widen(discords) + L"\\" + exe);
    if (cinders) { put(home + L"\\phoenix\\phoenix-" + widen(cinders) + L"\\" + exe); put(home + L"\\phoenix\\.cinder-phoenix"); }
    if (config) put(home + L"\\launcher.json", *config);
    refresh();
}

void url(const wchar_t* sub, const std::wstring* set, std::wstring* get) {
    std::wstring key = std::wstring(L"Software\\Classes\\discord\\") + sub;
    if (set) RegSetKeyValueW(HKEY_CURRENT_USER, key.c_str(), nullptr, REG_SZ, set->c_str(), (DWORD)((set->size() + 1) * 2));
    wchar_t b[1000] = L"(none)";
    DWORD n = sizeof b;
    if (get) { RegGetValueW(HKEY_CURRENT_USER, key.c_str(), nullptr, RRF_RT_REG_SZ, nullptr, b, &n); *get = b; }
}

int wmain() {
    wchar_t tmp[MAX_PATH];
    GetTempPathW(MAX_PATH, tmp);
    std::wstring id = L"cinder-installer-test-" + std::to_wstring(GetCurrentProcessId()), key = L"Software\\" + id;
    wchar_t full[MAX_PATH];   // %TEMP% can be a short name (INIMI~1)
    GetLongPathNameW(tmp, full, MAX_PATH);
    g_top = full + id;
    SetEnvironmentVariableW(L"LOCALAPPDATA", g_top.c_str());
    HKEY real, k;
    RegOpenCurrentUser(KEY_ALL_ACCESS, &real);
    if (RegCreateKeyExW(HKEY_CURRENT_USER, key.c_str(), 0, nullptr, 0, KEY_ALL_ACCESS, nullptr, &k, nullptr) || RegOverridePredefKey(HKEY_CURRENT_USER, k)) return 2;

    const std::wstring own = g_top + L"\\Cinder\\phoenix", other = g_top + L"\\Elsewhere";
    std::string named = "{\r\n    \"app_access\":  true,\r\n    \"nested\": {\"source\": \"no\", \"a\": [1, \"}\"]},\r\n    \"source\":  " + quoted(own) + ",\r\n    \"updates\":  \"auto\"\r\n}", empty = "{}", more = "{\"updates\": \"auto\"}";

    pc(nullptr, nullptr, nullptr);
    check("no Phoenix", S.phoenix, L"");
    pc("2.0.9", nullptr, nullptr);
    check("Discord's own", S.phoenix, L"2.0.9 (installed by Discord)");
    remember_phoenix();
    check("the launcher's default is not written down", config(), L"");

    pc(nullptr, "2.0.8", &named);   // the PC of #359: set up with install.ps1
    check("only Cinder's own copy", S.phoenix, L"2.0.8 (Cinder's own copy)");
    std::wstring before = config();
    remember_phoenix();
    check("launcher.json already names it: unchanged", config(), before);
    pc("2.0.9", "2.0.8", &named);
    check("both: the one the launcher uses", S.phoenix, L"2.0.8 (Cinder's own copy)");
    pc("2.0.9", "2.0.8", &more);
    check("both, none named: Discord's, as the launcher", S.phoenix, L"2.0.9 (installed by Discord)");
    remember_phoenix();
    check("and nothing is written", config(), widen(more));

    pc(nullptr, "2.0.8", nullptr);   // Cinder uninstalled, its Phoenix kept, installed again with the exe
    remember_phoenix();
    check("no launcher.json: the launcher is told", source(), own);
    pc(nullptr, "2.0.8", &empty);
    remember_phoenix();
    check("an empty launcher.json", config(), L"{\"source\": " + widen(quoted(own)) + L"}");
    pc(nullptr, "2.0.8", &more);
    remember_phoenix();
    check("the other settings stay", config(), L"{\"source\": " + widen(quoted(own)) + L", \"updates\": \"auto\"}");

    pc("2.0.9", nullptr, &named);   // Cinder's copy was deleted, Discord has its own by now
    check("the named folder is gone: Discord's", S.phoenix, L"2.0.9 (installed by Discord)");
    remember_phoenix();
    std::string text = named;
    text.replace(text.find(quoted(own)), quoted(own).size(), quoted(g_top + L"\\Discord"));
    check("only that value changes", config(), widen(text));

    std::string elsewhere = "{\"source\": " + quoted(other) + "}";
    pc("2.0.9", nullptr, &elsewhere);
    put(L"Elsewhere\\phoenix-2.0.7\\Discord.exe");
    refresh();
    check("a folder of the user's own", S.phoenix, L"2.0.7 (in " + other + L")");
    put(L"Elsewhere\\.cinder-phoenix");
    refresh();
    check("install.ps1 -Dir: Cinder's copy elsewhere", S.phoenix, L"2.0.7 (Cinder's own copy)");

    pc(nullptr, "2.0.8", nullptr);
    DeleteFileW((own + L"\\.cinder-phoenix").c_str());
    refresh();
    check("a phoenix folder without Cinder's marker is not used", S.phoenix, L"");
    pc(nullptr, "2.0.8", nullptr);
    DeleteFileW((own + L"\\phoenix-2.0.8\\Discord.exe").c_str());
    refresh();
    check("an incomplete copy is not used", S.phoenix, L"");
    pc(nullptr, "2.0.8", nullptr, 1);
    check("PTB has its own", S.phoenix_dir, g_top + L"\\Cinder\\ptb\\phoenix");
    std::string broken = "{\"source\": \"C:\\\\cut of";
    pc(nullptr, "2.0.8", &broken);
    remember_phoenix();
    check("a damaged launcher.json is no crash", S.phoenix, L"2.0.8 (Cinder's own copy)");
    check("json: \\u and \\\\", json_string("{\"source\":\"C:\\\\J\\u00f6ran\\u0027s\"}", "source"), L"C:\\J\u00f6ran's");

    // discord://
    std::wstring exe = L"\"" + g_top + L"\\Cinder\\app\\Cinder.exe\" -- --url -- \"%1\"", got;
    std::string cfg = "{\"url_handler\": \"\\\"" + quoted(g_top + L"\\Cinder\\app\\Cinder.exe").substr(1);
    cfg.pop_back();
    cfg += "\\\" -- --url -- \\\"%1\\\"\"}";
    pc("2.0.9", nullptr, &cfg);
    std::wstring build = L"\"" + g_top + L"\\CINDER\\builds\\phoenix-2.0.9\\Discord.exe\" --url -- \"%1\"", stock = L"\"C:\\stock\\Discord.exe\"";
    url(L"shell\\open\\command", &build, nullptr);
    restore_url_handler();
    url(L"shell\\open\\command", nullptr, &got);
    check("discord:// points at the build: back to Cinder.exe", got, exe);
    url(L"shell\\open\\command", &stock, nullptr);
    restore_url_handler();
    url(L"shell\\open\\command", nullptr, &got);
    check("one that is not Cinder's stays", got, stock);
    pc("2.0.9", nullptr, &empty);
    url(L"shell\\open\\command", &build, nullptr);
    restore_url_handler();
    url(L"shell\\open\\command", nullptr, &got);
    check("Cinder does not handle the links: left alone", got, build);

    remove_tree(g_top);
    RegCloseKey(k);
    RegOverridePredefKey(HKEY_CURRENT_USER, nullptr);
    RegDeleteTreeW(real, key.c_str());
    printf("%d failed\n", fails);
    return fails;
}
