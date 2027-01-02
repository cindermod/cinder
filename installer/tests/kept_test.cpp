// What an uninstall says about the Discord that Cinder downloaded
// (installer/kept.h). Made-up empty folders in a new temp folder. Nothing here uninstalls or deletes
// anything but those: each by its name, and only while it is empty.
//   installer\tests\kept_test.cmd
#define wWinMain installer_main
#include "../installer.cpp"
#undef wWinMain
#include <cstdio>

using namespace kept;
int fails = 0;
void check(const char* name, bool ok) {
    printf("%s: %s\n", ok ? "PASS" : "FAIL", name);
    if (!ok) fails++;
}
std::vector<std::wstring> made, files;
std::wstring folder(const std::wstring& p) {
    if (CreateDirectoryW(p.c_str(), nullptr)) made.push_back(p);
    return p;
}
void file(const std::wstring& p, const std::string& text) {
    HANDLE h = CreateFileW(p.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, 0, nullptr);
    DWORD n = 0;
    if (h == INVALID_HANDLE_VALUE) return;
    files.push_back(p);
    WriteFile(h, text.data(), (DWORD)text.size(), &n, nullptr);
    CloseHandle(h);
}

int main() {
    check("a path in install.json", recorded("{\"mode\": \"x\", \"phoenix_owned\" : \"C:\\\\a b\\\\phoenix\\\\\", \"z\": 1}").folder == L"C:\\a b\\phoenix\\");
    check("with other letters", recorded("\xEF\xBB\xBF{\"phoenix_owned\": \"C:\\\\\xC3\xA5\\\\\\u00e5\"}").folder == L"C:\\\x00e5\\\x00e5");
    for (const char* s : {"{}", "{\"phoenix_owned\": null}", "{\"phoenix\": \"C:\\\\x\"}"})
        check("none recorded", recorded(s).known && recorded(s).folder.empty());
    for (const char* s : {"", "nonsense", "{\"phoenix_owned\": \"C:\\\\x", "{\"phoenix_owned\": 5}", "{\"phoenix_owned\": \"C:\\x\"}", "{\"phoenix_owned\"}"})
        check("can't be read", !recorded(s).known);

    wchar_t tmp[MAX_PATH + 1], root_[MAX_PATH + 1];
    if (!GetTempPathW(MAX_PATH, tmp) || !GetTempFileNameW(tmp, L"kpt", 0, root_)) return 2;
    std::wstring root = std::wstring(root_) + L".d";
    DeleteFileW(root_);
    if (!CreateDirectoryW(root.c_str(), nullptr)) return 2;
    made.push_back(root);
    std::wstring home = folder(root + L"\\Cinder"), px = folder(home + L"\\phoenix"), near_ = folder(home + L"\\phoenix2");
    std::wstring mine = folder(home + L"\\mine"), deep = folder(mine + L"\\A long folder name"), out = folder(root + L"\\elsewhere");

    check("the same folder", in(px, px) == kYes && in(px + L"\\", px) == kYes && in(px, px + L"\\") == kYes);
    check("other case, slashes and dots", in(root + L"\\CINDER/x/..\\PHOENIX", px) == kYes);
    check("in it, not beside it", in(deep, mine) == kYes && in(deep, home) == kYes && in(near_, px) == kNo && in(mine, deep) == kNo);
    check("can't tell", in(L"phoenix", home) == kUnsure && in(L"", home) == kUnsure && in(root + L"\\missing", home) == kUnsure);
    wchar_t small_[MAX_PATH + 1];
    if (GetShortPathNameW(deep.c_str(), small_, MAX_PATH) && deep != small_) check("a short name", in(small_, mine) == kYes);
    else printf("SKIP: a short name (this drive has none)\n");

    check("nothing downloaded", downloaded(home).known && downloaded(home).folder.empty() && !goes(downloaded(home), home));
    for (const std::wstring& p : {px, px + L"\\"}) {
        Discord d{p, true};
        check("without Cinder's marker it never goes", !goes(d, home));
    }
    check("one elsewhere stays", !goes({out, true}, home));
    check("can't tell: it stays", !goes({L"phoenix", true}, home) && !goes({L"", false}, home));
    file(px + L"\\.cinder-phoenix", "x");
    check("goes when everything in Cinder's folder does", goes({px + L"\\", true}, home) && !goes({px, true}, mine));
    check("found without install.json", downloaded(home).folder == px);
    check("nothing stays, nothing is said", stays({}).empty() && stays({L"", false}).empty());
    check("one that stays is named, and a tiny one has no size", stays({px, true}).find(L"downloaded stays:\n" + px + L"\nKeep it if") != std::wstring::npos);
    file(px + L"\\big", std::string(2 << 20, 'x'));
    file(folder(px + L"\\in it") + L"\\more", std::string(1 << 20, 'x'));
    check("with its size, the folders in it too", stays({px, true}).find(L"stays (3 MB):\n" + px + L"\n") != std::wstring::npos);
    check("another Cinder can use it too", stays({px, true}).find(L"if another Cinder uses it. If not, you can delete") != std::wstring::npos);
    check("without Cinder's marker nobody is told to delete it", stays({out, true}).find(out) != std::wstring::npos && stays({out, true}).find(L"delete") == std::wstring::npos);
    check("one that Cinder downloaded for itself isn't a stand-in", !stands_in(home, "{}", true) && !stands_in(home, "{\"own_app\": false}", true));
    check("a stand-in by launcher.json", stands_in(home, "{\"own_app\": true}", true));
    file(px + L"\\.cinder-renewed", "x");
    check("a stand-in by its mark, and it goes", stands_in(home, "{}", true) && goes(downloaded(home), home));
    check("not without Discord's own app, or when it is the Discord to use", !stands_in(home, "{}", false) && !stands_in(home, "{\"own_app\": true, \"source\": \"C:\\\\x\"}", true));
    // PTB and Canary: a folder, settings and a Discord of their own, so none of them can say that stable's copy may go
    std::wstring canary = folder(home + L"\\canary");
    check("stable's stand-in is none for Canary", !stands_in(canary, "{}", true) && downloaded(canary).folder.empty() && !goes({px, true}, canary));
    bool apart = true;
    for (int ch = 0; ch < 3; ch++) {
        S.channel = ch;
        apart = apart && cinder_home() == cinder_home(ch) && launcher_json(ch) == cinder_home(ch) + L"\\launcher.json";
        for (int other = 0; other < ch; other++) apart = apart && cinder_home(ch) != cinder_home(other) && discord_dir(ch) != discord_dir(other);
    }
    S.channel = 0;
    check("each channel looks at its own folder, settings and Discord", apart);
    DeleteFileW((px + L"\\.cinder-renewed").c_str());
    file(near_ + L"\\.cinder-phoenix", "x");
    check("two of them: the question can't name both, so both stay", !goes({px, true}, home) && !goes({near_, true}, home));
    DeleteFileW((near_ + L"\\.cinder-phoenix").c_str());
    std::wstring odd = folder(L"\\\\?\\" + near_ + L"\\.. ");
    check("a folder called \".. \" is not the one above", goes({px, true}, home));
    DeleteFileW((px + L"\\.cinder-phoenix").c_str());
    std::wstring dir = folder(px + L"\\.cinder-phoenix");
    check("a folder with the marker's name is none", downloaded(home).folder.empty() && !goes({px, true}, home));
    RemoveDirectoryW(dir.c_str());
    file(deep + L"\\.cinder-phoenix", "x");
    check("one deeper down stays, only the one in phoenix goes", !goes({deep, true}, home));
    check("found deeper down without install.json", downloaded(home).folder == deep);
    std::wstring ptb = folder(home + L"\\ptb"), ptb_px = folder(ptb + L"\\phoenix");
    file(ptb_px + L"\\.cinder-phoenix", "x");
    check("PTB's own doesn't count for stable", downloaded(home).folder == deep);
    S.channel = 1;
    check("but it does for PTB", downloaded(ptb).folder == ptb_px && goes(downloaded(ptb), ptb));
    S.channel = 0;
    file(home + L"\\install.json", "{\"phoenix_owned\": \"C:\\\\");
    check("install.json is broken", !downloaded(home).known);

    for (auto& f : files) DeleteFileW(f.c_str());
    for (size_t i = made.size(); i-- > 0;) RemoveDirectoryW(made[i].c_str());
    check("cleaned up", !exists(root));
    printf("%d failed\n", fails);
    return fails ? 1 : 0;
}
