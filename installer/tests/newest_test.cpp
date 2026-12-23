// When CinderInstaller.exe offers a newer release, and how it holds and cleans up what it downloaded
// (installer/newest.h). Made-up versions and files in a temp folder of its own: no window, no
// installer and no download. The signature and the download are launcher/tests/test_newest.py's.
//   installer\tests\newest_test.cmd
#define wWinMain installer_main
#include "../installer.cpp"
#undef wWinMain
#include <cstdio>

using namespace newest;
int fails = 0;
void check(const char* name, bool ok) {
    printf("%s: %s\n", ok ? "PASS" : "FAIL", name);
    if (!ok) fails++;
}
bool is(const Version& v, unsigned a, unsigned b, unsigned c) { return v.ok && v.n[0] == a && v.n[1] == b && v.n[2] == c; }
bool put(const std::wstring& path, const std::string& text) { return write_file(path, (const uint8_t*)text.data(), text.size()); }

int wmain(int argc, wchar_t** argv) {
    if (argc > 1 && !wcscmp(argv[1], L"net")) {
        ULONGLONG t = GetTickCount64();
        std::string s = first_bytes(kHost, kPath);
        printf("%zu bytes in %llu ms, version %ls\n", s.size(), GetTickCount64() - t, version_in(s).ok ? text_of(version_in(s)).c_str() : L"(none)");
        t = GetTickCount64();
        s = first_bytes(L"no-such-name.invalid", L"/");
        printf("an address that isn't there: %zu bytes in %llu ms\n", s.size(), GetTickCount64() - t);
        return 0;
    }

    check("a.b.c", is(version_of(std::string("0.33.0")), 0, 33, 0) && is(version_of(std::wstring(L"12.0.999999")), 12, 0, 999999));
    for (const char* bad : {"", "1", "1.2", "1.2.3.4", "1.2.3 ", " 1.2.3", "01.2.3", "1.2.03", "1.2.-3", "1..3", "1.2.3+abc", "1.2.1000000",
                            "1.2.x", "1.2.3/../..", "1.2.3\r", "a.b.c", ".1.2", "1.2.3\"", "99999999999999999999.0.0"})
        check((std::string("not a version: ") + bad).c_str(), !version_of(std::string(bad)).ok);
    check("a digit of another script is none", !version_of(std::wstring(L"1.2.\x0663")).ok);
    check("a build id", is(version_of(std::wstring(L"0.3.1+1a2b3c4"), true), 0, 3, 1) && !version_of(std::wstring(L"0.3.1x"), true).ok);

    const std::string head = "cinder\t1\nversion\t";
    check("the list's version", is(version_in(head + "0.33.0\nbuild\t0.33.0+abc\n"), 0, 33, 0));
    check("a list that is cut off", !version_in(head + "0.33.0").ok && !version_in("cinder\t1\n").ok && !version_in("").ok);
    check("another list", !version_in("cinder\t2\nversion\t0.33.0\n").ok && !version_in("<html>\nversion\t0.33.0\n").ok);
    check("text instead of a version", !version_in(head + "0.33.0 is bad, go to x\n").ok);

    Version v = version_of(std::string("0.33.0"));
    check("newer than both", newer_than(v, L"0.32.2+abc", L"0.32.9+abc") && newer_than(v, L"0.32.2+abc", L""));
    check("each part counts as a number", newer_than(version_of(std::string("0.10.0")), L"0.9.9+a", L"") && !newer_than(version_of(std::string("0.9.9")), L"0.10.0+a", L""));
    check("the same one is not offered", !newer_than(v, L"0.33.0+abc", L"") && !newer_than(v, L"0.32.2+abc", L"0.33.0+def"));
    check("nor one below the installed Cinder", !newer_than(v, L"0.32.2+abc", L"0.34.0+abc"));
    check("nor one below this installer", !newer_than(v, L"0.34.0+abc", L"0.32.2+abc"));
    check("nor anything when a version can't be read", !newer_than(v, L"dev", L"") && !newer_than(v, L"0.32.2", L"who knows") && !newer_than({}, L"0.1.0", L""));
    check("never an older Cinder over a newer one", too_old(L"0.9.9+abc", L"0.10.0+def").find(L"Cinder 0.10.0 is already installed") == 0);
    check("the same one again, a newer one or a first one", too_old(L"0.32.2+abc", L"0.32.2+def").empty() && too_old(L"0.33.0", L"0.32.2").empty() && too_old(L"0.33.0", L"").empty());
    check("a version that can't be read can be repaired", too_old(L"0.33.0", L"who knows").empty());
    O.latest = v;
    S.version = L"0.32.2+abc";
    check("offered", offered() && shown() == L"0.33.0");
    S.uninstall_mode = true;
    check("never while uninstalling", !offered());
    S.uninstall_mode = false;

    O.folder = new_folder();
    std::wstring first = O.folder, second = new_folder();
    check("a new folder each time", !first.empty() && !second.empty() && first != second);
    if (first.empty() || second.empty()) return 2;
    RemoveDirectoryW(second.c_str());

    const std::wstring exe = first + L"\\" + kInstaller;
    const std::wstring abc = L"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";   // SHA-256 of "abc"
    put(exe, "abc");
    HANDLE f = hold(exe, abc);
    check("the right file is held", f != INVALID_HANDLE_VALUE);
    check("nobody can write to it", !put(exe, "abd"));
    check("nor delete it", !DeleteFileW(exe.c_str()));
    check("nor put another one in its place", put(first + L"\\other", "x") && !MoveFileExW((first + L"\\other").c_str(), exe.c_str(), MOVEFILE_REPLACE_EXISTING));
    if (f != INVALID_HANDLE_VALUE) CloseHandle(f);
    put(exe, "abd");
    check("a changed file is refused", hold(exe, abc) == INVALID_HANDLE_VALUE);
    check("and without a checksum every file", hold(exe, L"") == INVALID_HANDLE_VALUE);
    HANDLE w = CreateFileW(exe.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
    put(exe, "abc");
    check("and one that somebody else can still write to", w != INVALID_HANDLE_VALUE && hold(exe, abc) == INVALID_HANDLE_VALUE);
    if (w != INVALID_HANDLE_VALUE) CloseHandle(w);

    make_dirs(first + L"\\app\\_internal\\deep");
    O.files = {exe, first + L"\\never written", first + L"\\app\\a", first + L"\\app\\_internal\\deep\\b"};
    put(O.files[2], "a");
    put(O.files[3], "b");
    put(exe, "abc");
    clean_up(exe);
    check("the new installer stays while it runs, the rest goes", exists(exe) && !exists(first + L"\\app") && O.folder == first && O.files.size() == 1);
    clean_up();
    check("what it wrote is gone, and the empty folders", !exists(exe) && !exists(first + L"\\app"));
    check("what it didn't write stays", exists(first + L"\\other") && O.folder.empty() && O.files.empty());
    DeleteFileW((first + L"\\other").c_str());
    RemoveDirectoryW(first.c_str());

    // This program has no Cinder in it, so getting the new one fails right there.
    std::wstring why = fetch(L"0.33.0", L"0.32.2", L"");
    first = O.folder;
    clean_up();
    check("a failed download leaves nothing", !why.empty() && !first.empty() && !exists(first));

    printf("%s\n", fails ? "FAILED" : "all passed");
    return fails ? 1 : 0;
}
