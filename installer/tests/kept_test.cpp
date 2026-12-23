// What an uninstall says about the Discord that Cinder downloaded, and which folders it leaves alone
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

    check("nothing downloaded", downloaded(home).known && downloaded(home).folder.empty() && !goes(downloaded(home), home) && !holds(px, downloaded(home)));
    for (const std::wstring& p : {px, px + L"\\"}) {
        Discord d{p, true};
        check("the recorded one is left alone", holds(px, d) && !holds(near_, d) && !holds(mine, d));
        check("without Cinder's marker it never goes", !goes(d, home));
    }
    check("so is a folder it is in", holds(mine, {deep, true}) && !holds(px, {deep, true}));
    check("and everything in it", holds(mine, {home, true}));
    check("one elsewhere stays and keeps nothing", !goes({out, true}, home) && !holds(mine, {out, true}));
    check("can't tell: left alone", holds(mine, {L"phoenix", true}) && holds(mine, {L"", false}) && !goes({L"", false}, home));
    file(px + L"\\.cinder-phoenix", "x");
    check("goes when everything in Cinder's folder does", goes({px + L"\\", true}, home) && !goes({px, true}, mine));
    check("the marker alone counts", holds(px, {L"", true}) && holds(px, {out, true}));
    check("found without install.json", downloaded(home).folder == px);
    DeleteFileW((px + L"\\.cinder-phoenix").c_str());
    file(deep + L"\\.cinder-phoenix", "x");
    check("found deeper down without install.json", downloaded(home).folder == deep && goes(downloaded(home), home));
    check("Cinder's own folder with another one in it", inside(mine, {px, true}) && inside(mine, {L"", true}) && inside(px, {px, true}) &&
                                                            !inside(near_, {px, true}) && !inside(near_, {L"phoenix", true}) && !inside(root + L"\\missing", {px, true}));
    check("a folder around a marker is left alone", holds(mine, {L"", true}) && holds(mine, {out, true}) && !holds(near_, {L"", true}));
    file(near_ + L"\\.cinder-phoenix", "x");
    check("two of them: the question can't name both, so both stay", !goes({deep, true}, home) && holds(mine, {deep, true}) && holds(near_, {deep, true}));
    std::wstring ptb = folder(home + L"\\ptb"), ptb_px = folder(ptb + L"\\phoenix");
    DeleteFileW((near_ + L"\\.cinder-phoenix").c_str());
    file(ptb_px + L"\\.cinder-phoenix", "x");
    check("PTB's own doesn't count for stable", downloaded(home).folder == deep && goes({deep, true}, home));
    S.channel = 1;
    check("but it does for PTB", downloaded(ptb).folder == ptb_px && goes(downloaded(ptb), ptb));
    S.channel = 0;
    file(home + L"\\install.json", "{\"phoenix_owned\": \"C:\\\\");
    check("install.json is broken", !downloaded(home).known);

    std::wstring left;
    for (const wchar_t* d : {L"C:\\x\\app.prev", L"C:\\x\\app", L"C:\\x\\app.prev", L"C:\\x\\app"}) name(left, d);
    check("app is named beside app.prev, each once", left == L"\nC:\\x\\app.prev\nC:\\x\\app");

    for (auto& f : files) DeleteFileW(f.c_str());
    for (size_t i = made.size(); i-- > 0;) RemoveDirectoryW(made[i].c_str());
    check("cleaned up", !exists(root));
    printf("%d failed\n", fails);
    return fails ? 1 : 0;
}
