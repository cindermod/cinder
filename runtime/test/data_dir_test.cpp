// core/data_dir.h: which folder may be Cinder's own, and what an unusable CINDER_DATA_DIR gives. Only
// a temporary folder is used. Build and run with test/data_dir_test.cmd or test/data_dir_test.sh.
#include "core/data_dir.h"
#include <cstdio>
#include <cstdlib>
#include <fstream>
#ifndef _WIN32
#include "core/platform.h"
#include <unistd.h>
void vp_log(const char*, ...) {}
#endif

namespace fs = std::filesystem;
static int failed = 0;
static void check(const char* what, bool ok) {
    printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failed++;
}
static bool is_empty_folder(const fs::path& p) {
    std::error_code ec;
    return fs::is_directory(p, ec) && fs::is_empty(p, ec);
}

// What Cinder does with CINDER_DATA_DIR set to p.
static fs::path given(const fs::path& p) {
#ifdef _WIN32
    return plat::usable_data_dir(p);
#else
    setenv("CINDER_DATA_DIR", p.c_str(), 1);
    return plat::data_dir();
#endif
}

// A link to a folder: a junction on Windows, which needs no rights.
static bool make_link(const fs::path& to, const fs::path& at) {
#ifdef _WIN32
    const std::wstring line = L"mklink /J \"" + at.native() + L"\" \"" + to.native() + L"\" >nul";
    return _wsystem(line.c_str()) == 0;
#else
    std::error_code ec;
    fs::create_directory_symlink(to, at, ec);
    return !ec;
#endif
}

int main(int argc, char** argv) {
    (void)argc, (void)argv;
#ifdef _WIN32
    const fs::path tag = L"cinder-data-dir-test-" + std::to_wstring(GetCurrentProcessId());
    const char* roots[] = {"C:\\", "C:/", "C:\\.", "C:\\a\\..", "\\\\server\\share", "\\\\server\\share\\", "\\\\?\\C:\\", "\\\\?\\C:\\a\\..",
                           "\\\\?\\UNC\\server\\share", "\\\\?\\UNC\\server\\share\\", "\\\\?\\unc\\server\\share\\a\\..", "\\\\?\\UNC\\server",
                           "\\\\.\\C:\\data", "\\\\?\\Volume{1}\\data", "\\\\?\\GLOBALROOT\\Device\\Disk1\\data", "C:", "C:data", "\\", "\\data"};
    const char* fine[] = {"C:\\data", "C:/Users/you/AppData/Local/Cinder", "\\\\server\\share\\data", "\\\\?\\C:\\data",
                          "\\\\?\\UNC\\server\\share\\data", "\\\\?\\unc\\server\\share\\data\\"};
#else
    const fs::path tag = "cinder-data-dir-test-" + std::to_string(getpid());
    const char* roots[] = {"/", "//", "/.", "/a/..", "/../"};
    const char* fine[] = {"/data", "/home/you/.local/share/cinder", "/data/"};
#endif
    // (these are only looked at, no folder is made)
    for (const char* p : roots) check(p, !plat::safe_base(p));
    for (const char* p : {"", ".", "..", "data", "./data", "../data"}) check(*p ? p : "(empty)", !plat::safe_base(p));
    for (const char* p : fine) check(p, plat::safe_base(p));

#ifdef _WIN32
    for (const wchar_t* p : {L"C:\\", L"\\\\server\\share\\", L"\\\\?\\GLOBALROOT\\Device\\HarddiskVolume5", L"\\\\?\\GLOBALROOT\\Device\\HarddiskVolume5\\"})
        check("where a link leads: a root", !plat::safe_target(p));
    for (const wchar_t* p : {L"C:\\data", L"\\\\server\\share\\data", L"\\\\?\\GLOBALROOT\\Device\\HarddiskVolume5\\data"})
        check("where a link leads: a folder", plat::safe_target(p));
    for (const std::wstring& v : {std::wstring(L"C:\\one"), std::wstring(259, L'x'), std::wstring(260, L'x'), std::wstring(700, L'x'), std::wstring()}) {
        SetEnvironmentVariableW(L"CINDER_DATA_DIR", v.empty() ? nullptr : v.c_str());
        const std::wstring got = plat::data_dir_setting();
        SetEnvironmentVariableW(L"CINDER_DATA_DIR", L"C:\\another");
        check("the setting is a copy, however long", got == v);
    }
#endif
    check("a root as it really is", !plat::safe_resolved(fs::temp_directory_path().root_path()));

    const fs::path before = fs::current_path(), t = fs::temp_directory_path() / tag;
    if (!fs::create_directory(t)) return printf("cannot make a new temporary folder\n"), 1;
    const fs::path one = t / "one", two = t / "two", made = t / "new" / "Cinder", file = t / "file";
    for (const fs::path& p : {one, two}) {
        fs::create_directory(p);
        fs::permissions(p, fs::perms::owner_all);
    }
    std::ofstream(file) << "a file";

    check("a full path is made and used", given(made) == made && is_empty_folder(made));
    check("a folder that is there is used, nothing is left in it", given(one) == one && is_empty_folder(one));
    check("a file is refused and stays", given(file).empty() && fs::file_size(file) == 6);
    check("a folder below a file is refused", given(file / "Cinder").empty());
#ifdef _WIN32
    const fs::path usual = t / "usual";
    check("the normal folder is made and used", plat::normal_data_dir(usual) == usual && is_empty_folder(usual));
    check("and used again", plat::normal_data_dir(usual) == usual);
    check("a file in its place is refused and stays", plat::normal_data_dir(file).empty() && fs::file_size(file) == 6);
    check("so is one it would be below", plat::normal_data_dir(file / "Cinder").empty());
    check("and a root or a relative folder", plat::normal_data_dir(L"C:\\").empty() && plat::normal_data_dir(L"data").empty());
    fs::remove(usual);
#else
    const fs::path letters = t / "J\xc3\xb6rg \xe6\x97\xa5\xe6\x9c\xac", bytes = t / "J\xf6rg";
    check("letters outside ASCII are used as they are", given(letters) == letters && is_empty_folder(letters));
    check("a name that isn't UTF-8 is refused before it is made", given(bytes).empty() && !fs::exists(bytes));
    fs::remove(letters);
#endif
    for (const char* relative : {"data", "./data", "../data"})
        for (const fs::path& at : {one, two}) {
            fs::current_path(at);
            check("a relative folder is refused wherever Discord runs", given(relative).empty());
        }
    fs::current_path(before);

    // Links. On Windows one to the root of a drive is only made when asked for ("links", in a VM): none may stay
    // behind on a computer somebody uses.
    const fs::path link = t / "link";
    std::error_code le;
    if (make_link(one, link)) {
        check("a link to a folder is used", given(link) == link && is_empty_folder(one));
        check("a folder behind a link is made", given(link / "below") == link / "below" && is_empty_folder(one / "below"));
        fs::remove(one / "below", le);
        fs::remove(link, le);
    } else check("a link can be made", false);
#ifdef _WIN32
    const bool roots_too = argc > 1 && std::string(argv[1]) == "links";
#else
    const bool roots_too = true;
#endif
    if (roots_too) {
        if (make_link(t.root_path(), link)) {
            check("a link to a root is refused", given(link).empty() && fs::is_directory(link));
            fs::remove(link, le);
        } else check("a link to a root can be made", false);
    } else printf("left out  a link to a root (argument: links)\n");
    check("no link is left", !fs::exists(fs::symlink_status(link, le)));
    check("and none was made", is_empty_folder(one) && is_empty_folder(two) && !fs::exists(t / "data"));

    for (const fs::path& p : {file, made, t / "new", one, two, t}) {   // (each one by name, and only if empty)
        std::error_code ec;
        if (!fs::remove(p, ec)) check("cleaned up", false);
    }
#ifdef __linux__
    // Each refusal says which folder and why.
    auto why = [&](const fs::path& p, const char* part) {
        const std::string s = given(p).empty() ? plat::data_dir_problem() : "";
        check(part, s.find(p.string() + ":") != s.npos && s.find(part) != s.npos);
    };
    fs::create_directory(t);
    std::ofstream(file) << "a file";
    fs::create_directory(one);
    fs::permissions(one, fs::perms::owner_all | fs::perms::group_read);
    why("/", "below the root");
    why("data", "full path");
    why(file / "Cinder", "can't be made");
    why(file, "can't be opened");
    why(one, "other users can open it");
    fs::permissions(one, fs::perms::owner_all);
    check("closed again it is used", given(one) == one);
    const std::string said = given(t / "J\xf6rg").empty() ? plat::data_dir_problem() : "";
    check("the reason for a name that isn't UTF-8 is UTF-8", said.ends_with("J\xef\xbf\xbdrg: its path has to be in UTF-8."));
    fs::remove_all(t);
#endif
    if (failed) printf("%d failed\n", failed);
    else printf("data_dir_test: ok\n");
    return failed != 0;
}
