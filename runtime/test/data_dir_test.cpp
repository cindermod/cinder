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

int main() {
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
    for (const char* relative : {"data", "./data", "../data"})
        for (const fs::path& at : {one, two}) {
            fs::current_path(at);
            check("a relative folder is refused wherever Discord runs", given(relative).empty());
        }
    fs::current_path(before);
    check("and none was made", is_empty_folder(one) && is_empty_folder(two) && !fs::exists(t / "data"));

    for (const fs::path& p : {file, made, t / "new", one, two, t}) {   // (each one by name, and only if empty)
        std::error_code ec;
        if (!fs::remove(p, ec)) check("cleaned up", false);
    }
    if (failed) printf("%d failed\n", failed);
    else printf("data_dir_test: ok\n");
    return failed != 0;
}
