// Which Phoenix CinderInstaller.exe uses, and what it tells the launcher about it (installer.cpp
// find_phoenix, remember_phoenix, restore_url_handler). Temp folders, and HKCU redirected to a key of
// its own: nothing is installed and the real Cinder and Discord are not looked at.
//   installer\tests\phoenix_test.cmd
// [hook] each time launcher.json is opened to be read: g_hook gets how many times that was, and false makes it fail (as
// while a virus scanner or a backup has the file)
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shlobj.h>
#include <cstdio>
#include <functional>
#include <string>
std::function<bool(int)> g_hook;
int g_reads = 0;
HANDLE WINAPI open_file(LPCWSTR p, DWORD access, DWORD share, LPSECURITY_ATTRIBUTES sa, DWORD how, DWORD flags, HANDLE t) {
    size_t n = wcslen(p);
    if (g_hook && access == GENERIC_READ && n > 14 && !_wcsicmp(p + n - 14, L"\\launcher.json") && !g_hook(++g_reads)) {
        SetLastError(ERROR_SHARING_VIOLATION);
        return INVALID_HANDLE_VALUE;
    }
    return CreateFileW(p, access, share, sa, how, flags, t);
}
// Desktop, Start Menu and the like: folders of this run (nothing at all before there is one)
std::wstring g_known;
HRESULT test_folder(REFKNOWNFOLDERID id, DWORD, HANDLE, PWSTR* out) {
    if (g_known.empty()) ExitProcess(9);
    wchar_t name[16];
    swprintf_s(name, L"\\%08lx", id.Data1);
    std::wstring path = g_known + name;
    *out = (PWSTR)CoTaskMemAlloc((path.size() + 1) * sizeof(wchar_t));
    wcscpy_s(*out, path.size() + 1, path.c_str());
    return S_OK;
}
#define SHGetKnownFolderPath test_folder
#define CreateFileW open_file
#define wWinMain installer_main
#include "../installer.cpp"
#undef wWinMain
#undef CreateFileW
// [/hook]

int fails = 0;
void check(const char* name, const std::wstring& got, const std::wstring& want) {
    bool ok = got == want;
    printf("%s: %s\n", ok ? "PASS" : "FAIL", name);
    if (!ok) { fails++; printf("   got  %ls\n   want %ls\n", got.c_str(), want.c_str()); }
}

std::wstring g_base, g_top;   // g_base: made by this run alone, and all of it that is ever deleted
int g_used = 0;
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
    MoveFileW(g_top.c_str(), (g_base + L"\\used-" + std::to_wstring(++g_used)).c_str());
    if (!CreateDirectoryW(g_top.c_str(), nullptr)) { printf("FAIL: the last PC is still there\n"); ExitProcess(2); }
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
    wchar_t full[MAX_PATH], guid[40];   // %TEMP% can be a short name (USERNA~1)
    GUID g;
    DWORD n = GetTempPathW(MAX_PATH, tmp);
    if (!n || n >= MAX_PATH || !(n = GetLongPathNameW(tmp, full, MAX_PATH)) || n >= MAX_PATH || FAILED(CoCreateGuid(&g)) || !StringFromGUID2(g, guid, 40)) return 2;
    std::wstring id = std::wstring(L"cinder-installer-test-") + guid, key = L"Software\\" + id;
    g_base = std::wstring(full) + id;
    if (!CreateDirectoryW(g_base.c_str(), nullptr)) return 2;
    g_top = g_base + L"\\pc";
    g_known = g_base + L"\\known";
    HKEY real, k = nullptr;
    DWORD made = 0;
    if (!SetEnvironmentVariableW(L"LOCALAPPDATA", g_top.c_str()) || local_app() != g_top || RegOpenCurrentUser(KEY_ALL_ACCESS, &real) ||
        RegCreateKeyExW(HKEY_CURRENT_USER, key.c_str(), 0, nullptr, 0, KEY_ALL_ACCESS, nullptr, &k, &made) || made != REG_CREATED_NEW_KEY ||
        RegOverridePredefKey(HKEY_CURRENT_USER, k)) return 2;

    const std::wstring own = g_top + L"\\Cinder\\phoenix", other = g_top + L"\\Elsewhere";
    std::string named = "{\r\n    \"app_access\":  true,\r\n    \"nested\": {\"source\": \"no\", \"a\": [1, \"}\"]},\r\n    \"source\":  " + quoted(own) + ",\r\n    \"updates\":  \"auto\"\r\n}", empty = "{}", more = "{\"updates\": \"auto\"}";

    pc(nullptr, nullptr, nullptr);
    check("no Phoenix", S.phoenix, L"");
    pc("2.0.9", nullptr, nullptr);
    check("Discord's own", S.phoenix, L"2.0.9 (installed by Discord)");
    check("Discord's own is used: no older copy to tell about", S.newer + state_note(), L"");
    const std::string copy = "{\"source\": " + quoted(own) + "}";
    pc("2.0.10", "2.0.9", &copy);
    check("Discord's own is newer than Cinder's copy", S.phoenix + L" | " + S.newer, L"2.0.9 (Cinder's own copy) | 2.0.10");
    check("and both versions are named", state_note(), L"Discord has a newer version, 2.0.10. Cinder keeps using its own copy, 2.0.9. ");
    pc("2.0.9", "2.0.10", &copy);
    check("Cinder's copy is the newer one", S.newer, L"");
    pc("2.0.9", nullptr, nullptr);
    put(L"Cinder\\app\\Cinder.exe");
    put(L"Cinder\\app\\version.txt", "1.2.0");
    refresh();
    const std::wstring ready = cinder_row();
    check("Cinder is ready: it can be started", state_note() + (enabled(kLaunch) ? L"on" : L"off"), L"on");
    put(L"Cinder\\launcher.json", "{\"paused\": \"2.0.8\"}");
    refresh();
    check("paused for another Discord: that counts for nothing now", state_note(), L"");
    put(L"Cinder\\launcher.json", "{\"paused\": \"2.0.9\"}");
    refresh();
    check("paused for this one: it says so", state_note(), L"Cinder is paused for Discord 2.0.9, so Discord opens without it until an update supports that version. ");
    put(L"Cinder\\app\\install-unfinished");
    refresh();
    check("setup isn't finished: nothing to start", enabled(kLaunch) ? L"on" : L"off", L"off");
    check("and it says so", cinder_row() + L" | " + state_note(), ready + L" (setup isn't finished) | Setup isn't finished. Select Repair / Update to finish it. ");
    pc("2.0.9", nullptr, nullptr);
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
    // Discord's exe under another name: the one its discord-packaging.json has (as buildinfo.app_exe, the same cases)
    for (const auto& [manifest, want] : {std::pair{"{\"runtime_executable\": \"Next.exe\"}", L"2.0.9"}, {"{\"runtime_executable\": \"NEXT.EXE\"}", L"2.0.9"},
             {"{\"runtime_executable\": \"gone.exe\"}", L"2.0.7"}, {"{\"runtime_executable\": \"..\\\\phoenix-2.0.7\\\\Discord.exe\"}", L"2.0.7"}, {"{\"runtime_executable\": \"Next.dll\"}", L"2.0.7"},
             {"{\"runtime_executable\": 1}", L"2.0.7"}, {"{\"runtime_executable\": \"Next.exe\"", L"2.0.7"}, {"", L"2.0.7"}}) {
        pc("2.0.7", nullptr, nullptr);
        put(L"Discord\\phoenix-2.0.9\\Next.exe");
        put(L"Discord\\phoenix-2.0.9\\Next.dll");
        put(L"Discord\\phoenix-2.0.9\\discord-packaging.json", manifest);
        refresh();
        check((std::string("discord-packaging.json: ") + manifest).c_str(), S.phoenix, std::wstring(want) + L" (installed by Discord)");
        // (what an uninstall lets Discord's shortcuts start again: that build's exe)
        check("and its exe is Discord's own", discord_own().target.substr(discord_dir(0).size()),
              want == std::wstring(L"2.0.7") ? L"\\phoenix-2.0.7\\Discord.exe" : manifest == std::string("{\"runtime_executable\": \"NEXT.EXE\"}") ? L"\\phoenix-2.0.9\\NEXT.EXE" : L"\\phoenix-2.0.9\\Next.exe");
    }
    pc("2.0.7", nullptr, nullptr);
    put(L"Discord\\phoenix-2.0.9\\DiscordPTB.exe");
    refresh();
    check("another channel's exe counts, as in the launcher", S.phoenix, L"2.0.9 (installed by Discord)");
    pc(nullptr, "2.0.8", nullptr, 1);
    check("PTB has its own", S.phoenix_dir, g_top + L"\\Cinder\\ptb\\phoenix");
    std::string broken = "{\"source\": \"C:\\\\cut of";
    pc(nullptr, "2.0.8", &broken);
    remember_phoenix();
    check("a damaged launcher.json is no crash", S.phoenix, L"2.0.8 (Cinder's own copy)");
    check("it is replaced by a whole one", source() + (json_whole(read_text(launcher_json(0))) ? L" whole" : L" broken"), own + L" whole");
    check("and kept beside it", widen(read_text(launcher_json(0) + L".broken")), widen(broken));

    // cut off after any byte, or with something else wrong in it
    size_t bad = 0, kept = 0;
    std::vector<std::string> wrong = {"", "[]", "null", "{\"a\": 1,}", "{\"a\" 1}", "{\"a\": 01}", "{'a': 1}", "{\"a\": \"\\x\"}", "{\"a\": \"\n\"}",
                                      "{\"a\": 1} x", "{\"a\": \"\xff\"}"};
    for (size_t n = 1; n < named.size(); n++) wrong.push_back(named.substr(0, n));
    pc("2.0.9", "2.0.8", nullptr);
    for (const std::string& w : wrong) {
        put(L"Cinder\\launcher.json", w);
        DeleteFileW((launcher_json(0) + L".broken").c_str());
        refresh();
        bool ok = remember_phoenix();
        std::string now = read_text(launcher_json(0));
        if (!ok || !json_whole(now) || json_whole(w) || source() != L"") bad++;
        if (read_text(launcher_json(0) + L".broken") == w) kept++;
    }
    check("cut off anywhere: a whole file every time", std::to_wstring(bad) + L" bad", L"0 bad");
    check("and the broken one kept every time", std::to_wstring(kept), std::to_wstring(wrong.size()));

    // two recoveries before anybody looked: both originals are still there
    pc("2.0.9", nullptr, nullptr);
    put(L"Cinder\\launcher.json", "{\"first");
    refresh();
    bool first = remember_phoenix();
    put(L"Cinder\\launcher.json", "{\"updates\": \"auto\"} x");
    bool second = remember_phoenix();
    check("two recoveries: both originals", widen(read_text(launcher_json(0) + L".broken") + "|") + (first && second ? L"saved|" : L"not saved|") +
          std::to_wstring(read_text(launcher_json(0) + L".broken-1").size()), L"{\"first|saved|21");
    check("and a whole file, in which updates ask first", config(), L"{\"updates\": \"notify\"}");

    // the same size and the same first MiB, only the end differs: two files, both saved whole (keep_once: a launcher.json
    // of that size is never replaced, below)
    std::string big = "{\"" + std::string((1 << 20) + 5000, 'a');
    pc("2.0.9", nullptr, nullptr);
    first = second = true;
    for (char end : {'1', '2', '1'}) {
        put(L"Cinder\\launcher.json", big + end);
        first = keep_once(launcher_json(0), launcher_json(0) + L".broken") && first;
    }
    std::wstring b0 = launcher_json(0) + L".broken";
    put(L"one", big + '1');
    put(L"two", big + '2');
    check("two that differ after the first MiB are both saved, once", std::wstring(first ? L"saved" : L"not saved") +
          (same_content(b0, g_top + L"\\one") ? L" one" : L"") + (same_content(b0 + L"-1", g_top + L"\\two") ? L" two" : L"") + (exists(b0 + L"-2") ? L" more" : L""), L"saved one two");
    check("a file that is not there is the same as nothing", same_content(g_top + L"\\gone", g_top + L"\\gone") ? L"same" : L"not known", L"not known");

    // exactly as much as is read, and more: only a file that was read to its end counts as whole. The first one has
    // no room for "source": written anyway, it would be one that cannot be read any more. Of a longer one nobody here knows
    // whether it is broken: it stays, its settings too, and the window says what is wrong
    for (int i = 0; i < 4; i++) {
        const wchar_t* what[] = {L"exactly the limit", L"one space more", L"one broken byte more", L"a broken end far behind"};
        std::string text = "{}" + std::string(kReadMax - 2, ' ') + std::vector<std::string>{"", " ", "x", std::string(9000, ' ') + "{"}[i];
        pc(nullptr, "2.0.8", nullptr);   // (so that "source" has to change)
        put(L"Cinder\\launcher.json", text);
        put(L"same", text);
        bool as_is = false;
        settings(0, &as_is);
        bool big = false, ok = remember_phoenix(&big);
        bool kept = same_content(launcher_json(0) + L".broken", g_top + L"\\same");
        bool untouched = same_content(launcher_json(0), g_top + L"\\same") && !exists(launcher_json(0) + L".new");
        check(("read to its end: " + std::string(what[i], what[i] + wcslen(what[i]))).c_str(),
              std::wstring(as_is ? L"whole" : L"not whole") + (ok ? L", saved" : L", not saved") + (big ? L", too big" : L"") + (kept ? L", the original kept" : L"") + (untouched ? L", untouched" : L""),
              i == 0 ? L"whole, not saved, too big, untouched" : L"not whole, not saved, too big, untouched");
    }
    // the Discord for Windows on ARM: each channel's own counts, and what is no program is not one
    {
        std::string arm(4096, '\0');
        arm.replace(0, 2, "MZ");
        arm[0x3c] = '\x80';
        arm.replace(0x80, 6, std::string("PE\0\0\x64\xaa", 6));
        pc("2.0.9", nullptr, nullptr);
        std::wstring stable = std::wstring(kDiscordDir[0]) + L"\\phoenix-2.0.9\\" + kDiscordExe[0];
        put(std::wstring(kDiscordDir[1]) + L"\\phoenix-2.0.9\\" + kDiscordExe[1]);
        auto said = [] { return std::wstring(discord_is_arm(0) ? L"arm" : L"no") + (discord_is_arm(1) ? L", arm" : L", no") + (discord_is_arm(2) ? L", arm" : L", no"); };
        check("no real program: not known as the ARM version", said(), L"no, no, no");
        put(stable, arm);
        check("the ARM version, and PTB is another one", said(), L"arm, no, no");
        put(std::wstring(kDiscordDir[0]) + L"\\phoenix-2.0.10\\" + kDiscordExe[0]);
        check("only the build that would be used counts", said(), L"no, no, no");
    }
    // the same for one with settings in it, also when Discord is where it says
    std::string long_cfg = "{\"updates\": \"auto\", \"app_access\": true" + std::string(kReadMax, ' ') + "}";
    pc("2.0.9", nullptr, &long_cfg);
    put(L"same", long_cfg);
    bool too_long = false, went_on = remember_phoenix(&too_long);
    std::wstring said = do_install(false);   // (stops before it unpacks anything)
    check("settings of over 1 MiB: stopped, said, and still there", std::wstring(went_on ? L"went on" : L"stopped") + (too_long ? L", too big" : L"") +
          (said.find(L"!Nothing was changed") == 0 && said.find(L"too big") != std::wstring::npos ? L", said" : L"") + (same_content(launcher_json(0), g_top + L"\\same") ? L", untouched" : L"") +
          (exists(launcher_json(0) + L".broken") || exists(g_top + L"\\Cinder\\app.new") ? L", more files" : L""), L"stopped, too big, said, untouched");

    // every step of a recovery fails: launcher.json cannot be read; its backup cannot be read, or not written;
    // the new file cannot be written, or not put in place. Never "saved", and what was there is still there.
    {
        const wchar_t* steps[] = {L"read", L"read the backup", L"write the backup", L"write the new one", L"put it in place"};
        for (int i = 0; i < 5; i++) {
            pc("2.0.9", nullptr, nullptr);
            put(L"Cinder\\launcher.json", "{\"cut");
            refresh();
            std::wstring path = launcher_json(0);
            HANDLE h = INVALID_HANDLE_VALUE;
            if (i == 0) h = CreateFileW(path.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
            if (i == 1) { put(L"Cinder\\launcher.json.broken", "{\"cut"); h = CreateFileW((path + L".broken").c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr); }
            if (i == 2) for (int n = 0; n < 1000; n++) CreateDirectoryW((path + L".broken" + (n ? L"-" + std::to_wstring(n) : L"")).c_str(), nullptr);
            if (i == 3) CreateDirectoryW((path + L".new").c_str(), nullptr);
            if (i == 4) h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);   // (no FILE_SHARE_DELETE)
            bool ok = remember_phoenix();
            if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
            // (a backup that cannot be read is no reason to stop: another one is written beside it)
            check(("step fails: " + std::string(steps[i], steps[i] + wcslen(steps[i]))).c_str(),
                  std::wstring(ok ? L"saved" : L"not saved") + (ok ? (read_text(path + L".broken-1") == "{\"cut" ? L", kept" : L", lost") : (config() == L"{\"cut" ? L", untouched" : L", changed")),
                  i == 1 ? L"saved, kept" : L"not saved, untouched");
        }
    }

    // [reads] launcher.json is read once, and what is written comes from that read
    {
        const std::string good = "{\"updates\": \"off\", \"app_access\": true, \"pin\": \"phoenix-2.0.8\"}", later = "{\"updates\": \"auto\", \"mine\": 1}";
        const std::wstring src = L"{\"source\": " + widen(quoted(own)) + L", ";
        auto state = [&](bool ok) { return (ok ? L"saved " : L"not saved ") + config() + (exists(launcher_json(0) + L".broken") ? L" +broken" : L"") + (exists(launcher_json(0) + L".new") ? L" +new" : L""); };
        auto run = [&](std::function<bool(int)> hook) { g_reads = 0; g_hook = hook; bool ok = remember_phoenix(); g_hook = nullptr; return state(ok); };
        pc("2.0.8", nullptr, &good);
        check("one read fails, nothing to change", run([](int n) { return n != 1; }), L"saved " + widen(good));
        check("no read works", run([](int) { return false; }), L"not saved " + widen(good));
        for (int fails : {1, 2}) {
            pc(nullptr, "2.0.8", &good);
            check(("read " + std::to_string(fails) + " fails, \"source\" is needed: the other settings stay").c_str(), run([=](int n) { return n != fails; }), L"saved " + src + widen(good).substr(1));
        }
        pc(nullptr, "2.0.8", &good);
        check("no read works, \"source\" is needed", run([](int) { return false; }), L"not saved " + widen(good));
        // somebody writes it right before it is replaced: the second read
        check("written meanwhile: made again from the new one", run([&](int n) { if (n == 2) put(L"Cinder\\launcher.json", later); return true; }), L"saved " + src + widen(later).substr(1));
        pc(nullptr, "2.0.8", &good);
        int count = 0;
        std::wstring got = run([&](int) { put(L"Cinder\\launcher.json", "{\"n\": " + std::to_string(++count) + "}"); return true; });
        check("written every time: theirs stays", got, L"not saved {\"n\": " + std::to_wstring(count) + L"}");
        // it can be read, but not replaced, until the next look at it; and it is in place, but can't be read back
        pc(nullptr, "2.0.8", &good);
        HANDLE lock = INVALID_HANDLE_VALUE;
        auto let_go = [&] { if (lock != INVALID_HANDLE_VALUE) CloseHandle(lock); lock = INVALID_HANDLE_VALUE; };
        got = run([&](int n) {
            if (n == 2) lock = CreateFileW(launcher_json(0).c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);   // (no FILE_SHARE_DELETE)
            if (n == 3) let_go();
            return true;
        });
        let_go();
        check("held for a moment: saved the second time", got + L" " + std::to_wstring(g_reads), L"saved " + src + widen(good).substr(1) + L" 5");
        pc(nullptr, "2.0.8", &good);
        check("saved, and then held: it is not said to be unchanged", run([](int n) { return n < 3; }), L"saved " + src + widen(good).substr(1));
        pc(nullptr, "2.0.8", nullptr);
        check("not there, and written meanwhile", run([&](int n) { if (n == 2) put(L"Cinder\\launcher.json", later); return true; }), L"saved " + src + widen(later).substr(1));
        std::string cut = "{\"cut";
        pc(nullptr, "2.0.8", &cut);
        put(L"Cinder\\install.json", "{\"gate\": \"Open\"}");
        HANDLE h = CreateFileW((g_top + L"\\Cinder\\install.json").c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
        std::wstring held = run(nullptr);
        CloseHandle(h);
        check("broken, and install.json can't be read now", held, L"not saved {\"cut");
        check("and a moment later", run(nullptr), L"saved " + src + L"\"app_access\": true, \"updates\": \"notify\"} +broken");

        // somebody's file under the name that the new settings are written to first
        pc(nullptr, "2.0.8", &good);
        put(L"theirs.txt", "theirs");
        bool linked = CreateHardLinkW((launcher_json(0) + L".new").c_str(), (g_top + L"\\theirs.txt").c_str(), nullptr) != 0;
        got = run(nullptr);
        check("a second name of somebody's file", std::wstring(linked ? L"linked " : L"no link ") + got + L" " + widen(read_text(g_top + L"\\theirs.txt")), L"linked saved " + src + widen(good).substr(1) + L" theirs");

        // the byte order mark an editor adds: the launcher reads past it
        std::string marked = "\xEF\xBB\xBF" + good;
        pc("2.0.8", nullptr, &marked);
        bool ok = remember_phoenix();
        check("a byte order mark: a whole file, and it stays", std::wstring(ok && read_text(launcher_json(0)) == marked ? L"same" : L"changed") + (exists(launcher_json(0) + L".broken") ? L" +broken" : L""), L"same");
        pc(nullptr, "2.0.8", &marked);
        check("a byte order mark, \"source\" is needed", run(nullptr), L"saved {\"source\": " + widen(quoted(own)) + L", " + widen(good).substr(1));

        // the window is older than what is on the disk
        std::string away = "{\"source\": " + quoted(other) + "}";
        pc("2.0.9", nullptr, &away);
        put(L"Elsewhere\\phoenix-2.0.8\\Discord.exe");
        check("the named folder is back: still named", run(nullptr), L"saved " + widen(away));
        pc("2.0.9", nullptr, &away);
        MoveFileW((g_top + L"\\Discord").c_str(), (g_top + L"\\moved").c_str());
        std::wstring said = do_install(false);   // (stops before it unpacks or stops anything)
        check("no Discord any more: said, nothing changed", (said.find(L"!Nothing was changed: Discord's new desktop app is not there") == 0 ? L"said, " : said) + state(true), L"said, saved " + widen(away));

        // "paused": gone, wherever it is, and only that
        for (const auto& [from, to] : {std::pair{"{\"paused\": \"2.0.9\"}", "{}"}, {"{\"paused\": \"2.0.9\", \"a\": 1}", "{\"a\": 1}"}, {"{\"a\": [1, 2],\r\n  \"paused\": \"2.0.9\"\r\n}", "{\"a\": [1, 2]\r\n}"},
                 {"{\"a\": 1, \"paused\" : null , \"b\": {\"paused\": 1}}", "{\"a\": 1, \"b\": {\"paused\": 1}}"}, {"{\"paused\": 1, \"a\": \"paused\", \"p\\u0061used\": 2}", "{\"a\": \"paused\"}"},
                 {"{\"pin\": \"phoenix-2.0.8\"}", "{\"pin\": \"phoenix-2.0.8\"}"}}) {
            std::string cfg = from;
            pc("2.0.9", nullptr, &cfg);
            bool ended = end_pause();
            check((std::string("not paused any more: ") + from).c_str(), state(ended), L"saved " + widen(to));
        }
    }
    // [/reads]

    // an escaped name is the same name
    std::string escaped = "{\"sour\\u0063e\": \"C:\\\\missing\"}";
    pc(nullptr, "2.0.8", &escaped);
    remember_phoenix();
    check("an escaped source is changed, not added again", config(), L"{\"sour\\u0063e\": " + widen(quoted(own)) + L"}");

    SetEnvironmentVariableW(L"LOCALAPPDATA", nullptr);
    bool none = home_known();
    SetEnvironmentVariableW(L"LOCALAPPDATA", L"Users\\x");
    bool relative = home_known();
    SetEnvironmentVariableW(L"LOCALAPPDATA", g_top.c_str());
    check("without a full LOCALAPPDATA nothing is done", std::to_wstring(none) + std::to_wstring(relative) + std::to_wstring(home_known()), L"001");

    // an install.ps1 install: its own record says what launcher.json held
    std::string rec = "{\"mode\": \"Replace\", \"gate\": \"Open\", \"phoenix\": " + quoted(own) + ", \"takeover\": [{\"mode\": \"x\"}]}";
    std::wstring full_cfg = L"{\"source\": " + widen(quoted(own)) + L", \"app_access\": true, \"check_update\": " + widen(quoted(g_top + L"\\Cinder\\install.ps1")) +
                            L", \"url_handler\": \"\\\"" + widen(quoted(g_top + L"\\Cinder\\app\\Cinder.exe")).substr(1);
    full_cfg.pop_back();
    std::wstring exe_q = full_cfg.substr(full_cfg.rfind(L"\"\\\"") + 1);
    full_cfg += L"\\\" -- --url -- \\\"%1\\\"\", \"url_icon\": \"" + exe_q + L"\\\",0\"}";
    for (const std::string* before_cfg : {(const std::string*)nullptr, (const std::string*)&broken}) {
        pc("2.0.9", "2.0.8", before_cfg);
        put(L"Cinder\\install.json", rec);
        put(L"Cinder\\install.ps1");
        refresh();
        check(before_cfg ? "broken, with install.json: Cinder's copy again" : "missing, with install.json: Cinder's copy again", S.phoenix, L"2.0.8 (Cinder's own copy)");
        remember_phoenix();
        check("and everything install.ps1 had set", config(), before_cfg ? full_cfg.substr(0, full_cfg.size() - 1) + L", \"updates\": \"notify\"}" : full_cfg);
    }
    pc("2.0.9", nullptr, &broken);
    put(L"Cinder\\install.json", rec.substr(0, 30));
    refresh();
    remember_phoenix();
    check("both records broken: the defaults, whole, and updates ask first", config(), L"{\"updates\": \"notify\"}");

    pc(nullptr, "2.0.8", &broken);
    HANDLE held = CreateFileW(launcher_json(0).c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
    bool saved = remember_phoenix();
    CloseHandle(held);
    check("in use: said, not ignored", (saved ? L"saved " : L"not saved ") + config(), L"not saved " + widen(broken));
    check("nothing left behind", exists(launcher_json(0) + L".new") ? L"launcher.json.new" : L"", L"");

    // the question about a new Discord version: install.ps1 beside the app, and launcher.json names it
    {
        const uint8_t script[] = "# the script\r\n";
        const size_t size = sizeof script - 1;
        const std::wstring ps = g_top + L"\\Cinder\\install.ps1";
        auto state = [&](bool ok) {
            return std::wstring(ok ? L"saved" : L"not saved") + (read_text(ps) == "# the script\r\n" ? L", script" : L", no script") +
                   (json_string(read_text(launcher_json(0)), "check_update") == ps ? L", named" : L", not named") + (exists(ps + L".cinder00.tmp") ? L", left over" : L"");
        };
        pc("2.0.9", nullptr, nullptr);
        check("update check: a new install", state(set_update_check(script, size)), L"saved, script, named");
        before = config();
        check("update check: a second time", state(set_update_check(script, size)), L"saved, script, named");
        check("update check: and nothing else is written", config(), before);
        pc("2.0.9", nullptr, &more);
        set_update_check(script, size);
        check("update check: the other settings stay", config(), L"{\"check_update\": " + widen(quoted(ps)) + L", \"updates\": \"auto\"}");
        pc("2.0.9", nullptr, nullptr, 1);
        set_update_check(script, size);
        check("update check: PTB has its own", json_string(read_text(launcher_json(1)), "check_update"), g_top + L"\\Cinder\\ptb\\install.ps1");
        pc("2.0.9", nullptr, nullptr);
        check("update check: no script in the installer", state(set_update_check(nullptr, 0)), L"not saved, no script, not named");
        CreateDirectoryW(cinder_home().c_str(), nullptr);
        CreateDirectoryW((ps + L".cinder00.tmp").c_str(), nullptr);
        check("update check: the script can't be written", set_update_check(script, size) || exists(ps) || exists(launcher_json(0)) ? L"went on" : L"stopped", L"stopped");

        // who made the install: the check writes a record of its own, which isn't install.ps1's
        pc("2.0.9", nullptr, nullptr);
        set_update_check(script, size);
        auto by = [&](const char* record) { if (record) put(L"Cinder\\install.json", record); return made_by_script(g_top + L"\\Cinder") ? L"script" : L"exe"; };
        check("made by: no record", by(nullptr), L"exe");
        check("made by: only what the update check wrote", by("{\"discord_build\": \"2.0.9\"}"), L"exe");
        check("made by: a skipped version", by("{\"skipped\": \"2.0.9\"}"), L"exe");
        check("made by: a version to try", by("{\"tried\": \"2.0.9\", \"discord_build\": \"2.0.9\"}"), L"exe");
        check("made by: install.ps1's record", by("{\"mode\": \"Alongside\", \"gate\": \"Open\"}"), L"script");
        check("made by: the same with a BOM", by("\xEF\xBB\xBF{\"mode\": \"Replace\"}"), L"script");
        check("made by: a record from before the mode was in it", by("{\"takeover\": []}"), L"script");
        check("made by: a broken record", by("{\"mode"), L"script");
        put(L"Cinder\\install.json", "{\"discord_build\": \"2.0.9\"}");
        put(L"Cinder\\launcher.json", "{\"cut");
        check("a broken launcher.json: the check's record doesn't switch the access choice off", widen(settings(0)),
              L"{\"check_update\": " + widen(quoted(ps)) + L", \"updates\": \"notify\"}");
    }

    // only finished builds
    pc("2.0.7", nullptr, nullptr);
    for (const wchar_t* n : {L"phoenix-2.0.9.partial", L"phoenix-2.0.9.old-1", L"phoenix-2.0.9x", L"phoenix-2.0.9 copy"}) put(std::wstring(L"Discord\\") + n + L"\\Discord.exe");
    make_dirs(g_top + L"\\Discord\\phoenix-2.0.10\\Discord.exe");
    refresh();
    check("an unfinished build is not used", S.phoenix, L"2.0.7 (installed by Discord)");
    put(L"Discord\\phoenix-2.0.8\\Discord.exe");
    put(L"Discord\\install-state\\phoenix.toml", "# x\r\nnextish = \"2.0.8\"\r\n  next = \"2.0.7\"\r\n");
    refresh();
    check("nor one Discord has not finished installing", S.phoenix, L"2.0.7 (installed by Discord)");
    put(L"Discord\\install-state\\phoenix.toml", "next = \"2.0.99\"");
    refresh();
    check("the recorded one is gone: the newest", S.phoenix, L"2.0.8 (installed by Discord)");
    put(L"Discord\\install-state\\phoenix.toml", "next = \"2.0.8\"");
    put(L"Cinder\\launcher.json", "{\"pin\": \"phoenix-2.0.7\"}");
    refresh();
    check("the launcher's pin first", S.phoenix, L"2.0.7 (installed by Discord)");

    // the same build as the launcher: patcher/buildinfo.py pick_version takes any digits (its test has the same folders)
    pc("2.0.7", nullptr, nullptr);
    put(L"Discord\\phoenix-02.0.9\\Discord.exe");
    refresh();
    check("a zero in front: the newest, as the launcher", S.phoenix, L"02.0.9 (installed by Discord)");
    put(L"Discord\\phoenix-2.0.9\\Discord.exe");
    refresh();
    check("both ways to write it: the one the launcher takes", S.phoenix, L"2.0.9 (installed by Discord)");
    put(L"Discord\\phoenix-2.0.10\\Discord.exe");
    refresh();
    check("ten comes after nine", S.phoenix, L"2.0.10 (installed by Discord)");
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

    // copies of an icon beside it, from a Cinder that was ended meanwhile; and names that somebody else gave
    {
        const std::wstring half = L".0123456789abcdef0123456789abcdef.cinder-new";
        std::wstring programs = known_folder(FOLDERID_Programs), desk = known_folder(FOLDERID_Desktop), found;
        std::vector<std::wstring> ours = {programs + L"\\Discord.lnk" + half, desk + L"\\Discord.lnk" + half, programs + L"\\Cinder.lnk" + half, desk + L"\\Cinder (try again).lnk" + half};
        std::vector<std::wstring> all = ours;
        for (const wchar_t* n : {L"\\Discord.lnk.cinder-new", L"\\Discord.lnk.0123.cinder-new", L"\\Other.lnk.0123456789abcdef0123456789abcdef.cinder-new", L"\\Cinder PTB.lnk.0123456789abcdef0123456789abcdef.cinder-new"})
            all.push_back(desk + n);
        for (const std::wstring& l : all) {
            make_dirs(l.substr(0, l.find_last_of(L'\\')));
            CloseHandle(CreateFileW(l.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, 0, nullptr));
        }
        for (const std::wstring& l : ours) found += std::to_wstring(std::count_if(all.begin(), all.end(), exists)) + L" ", DeleteFileW(l.c_str());
        check("the files are there", found, L"8 7 6 5 ");
        for (const std::wstring& l : ours) CloseHandle(CreateFileW(l.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, 0, nullptr));
        std::vector<std::wstring> half_made = half_icons();
        check("half made icons, and nobody else's", std::to_wstring(half_made.size()) + (std::is_permutation(half_made.begin(), half_made.end(), ours.begin(), ours.end()) ? L" ours" : L" others"), L"4 ours");
        for (const std::wstring& l : all) DeleteFileW(l.c_str());
    }

    // an uninstall without install.ps1: Discord's icon in the Start menu is read-only since Replace (install.ps1 Set-ReadOnly),
    // and so is a copy of it on the desktop. Both open Discord again all the same.
    {
        HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        pc("2.0.9", nullptr, nullptr);
        put(L"Cinder\\app\\Cinder.exe");
        std::wstring menu = known_folder(FOLDERID_Programs) + L"\\Discord.lnk", desk = known_folder(FOLDERID_Desktop) + L"\\Discord.lnk";
        for (const std::wstring& l : {menu, desk}) {
            make_dirs(l.substr(0, l.find_last_of(L'\\')));
            make_shortcut(l, app_dir() + L"\\Cinder.exe", app_dir(), L"x");
            SetFileAttributesW(l.c_str(), FILE_ATTRIBUTE_READONLY);
        }
        auto locked = [](const std::wstring& l) { return std::wstring(GetFileAttributesW(l.c_str()) & FILE_ATTRIBUTE_READONLY ? L"read-only" : L"writable"); };
        check("owned icons", std::to_wstring(own_icon(menu) + own_icon(desk)), L"2");
        check("both open Cinder", std::to_wstring(taken_shortcuts().size()), L"2");
        std::wstring left = give_back();
        check("read-only icons open Discord again", std::to_wstring(taken_shortcuts().size()) + L" open Cinder, " + locked(menu) + L", " + locked(desk) + left, L"0 open Cinder, writable, writable");
        check("a shortcut to another app is never ours", std::to_wstring(own_icon(menu) + own_icon(desk, true)), L"0");
        // and with Discord gone they go: they would open nothing
        pc(nullptr, nullptr, nullptr);
        for (const std::wstring& l : {menu, desk}) {
            make_dirs(l.substr(0, l.find_last_of(L'\\')));
            make_shortcut(l, app_dir() + L"\\Cinder.exe", app_dir(), L"x");
            SetFileAttributesW(l.c_str(), FILE_ATTRIBUTE_READONLY);
        }
        // but not when it only can't be seen: its folder is a link to a drive that is away, or can't be looked into
        const std::wstring dir = local_app() + L"\\Discord", away = g_base + L"\\drive";
        auto run = [](const std::wstring& what) { return _wsystem((what + L" >nul").c_str()) == 0; };
        CreateDirectoryW(away.c_str(), nullptr);
        bool made = run(L"mklink /J \"" + dir + L"\" \"" + away + L"\"") && MoveFileW(away.c_str(), (away + L"-away").c_str());
        left = give_back();
        check("Discord's folder is a link that leads nowhere now: the icons stay", (made ? L"" : L"no link, ") + std::to_wstring(taken_shortcuts().size()) + (left.empty() ? L", nothing said" : L", said so"), L"2, said so");
        RemoveDirectoryW(dir.c_str());
        made = CreateDirectoryW(dir.c_str(), nullptr) && run(L"icacls \"" + dir + L"\" /deny *S-1-1-0:(RD)");
        left = give_back();
        check("Discord's folder can't be looked into: the icons stay", (made ? L"" : L"not locked, ") + std::to_wstring(taken_shortcuts().size()) + (left.empty() ? L", nothing said" : L", said so"), L"2, said so");
        run(L"icacls \"" + dir + L"\" /remove:d *S-1-1-0");
        for (const std::wstring& l : {menu, desk}) SetFileAttributesW(l.c_str(), FILE_ATTRIBUTE_READONLY);
        // (the folder is still there now, with nothing in it)
        std::wstring were = std::to_wstring(taken_shortcuts().size()) + (discord_own().target.empty() ? L", no Discord, " : L", Discord, ");
        left = give_back();
        check("Discord is gone: so are the icons", were + (exists(menu) || exists(desk) ? L"there" : L"gone") + left, L"2, no Discord, gone");
        // a build whose program has another name, which only discord-packaging.json says
        put(L"Discord\\phoenix-2.0.9\\Other.exe");
        for (const char* json : {"{", "{\"runtime_executable\": \"Other.exe\"}"}) {
            put(L"Discord\\phoenix-2.0.9\\discord-packaging.json", json);
            for (const std::wstring& l : {menu, desk}) make_shortcut(l, app_dir() + L"\\Cinder.exe", app_dir(), L"x");
            left = give_back();
            check(json[1] ? "Discord's program has another name: the icons open it" : "and that name can't be read: the icons stay",
                  std::to_wstring(taken_shortcuts().size()) + L" open Cinder, " + (exists(menu) && exists(desk) ? L"both there" : L"gone") + L", " + path_leaf(discord_own().target) + (left.empty() ? L"" : L", said so"),
                  json[1] ? L"0 open Cinder, both there, Other.exe" : L"2 open Cinder, both there, , said so");
        }
        for (const std::wstring& l : {menu, desk}) { SetFileAttributesW(l.c_str(), FILE_ATTRIBUTE_NORMAL); DeleteFileW(l.c_str()); }
        // A 1.0.1 uninstall script would remove an unrelated Start Menu icon by name.
        const std::wstring other_icon = start_menu_lnk();
        make_shortcut(other_icon, discord_own().target, discord_own().dir, L"Other");
        put(L"Cinder\\install.ps1", "# .cinder-keep");
        bool readable = false, checks_icons = false;
        const bool knows_keep = script_keeps(cinder_home() + L"\\install.ps1", &readable, &checks_icons);
        check("old script cannot remove an unrelated icon", knows_keep && readable ? unsafe_old_icon(checks_icons) : L"not read", other_icon);
        check("the newer script checks its own icons", unsafe_old_icon(true), L"");
        check("the fallback names the installed executable", std::to_wstring(menu_conflict().find(app_dir() + L"\\Cinder.exe") != std::wstring::npos), L"1");
        if (SUCCEEDED(com)) CoUninitialize();
    }

    {
        OpenFolder in(g_base.substr(0, g_base.find_last_of(L'\\')));
        remove_tree(in, in.find(path_leaf(g_base)));
    }
    RegCloseKey(k);
    RegOverridePredefKey(HKEY_CURRENT_USER, nullptr);
    RegDeleteTreeW(real, key.c_str());
    printf("%d failed\n", fails);
    return fails;
}
