// core/data_dir_win.h: which folder CINDER_DATA_DIR may name on Windows. Only a temporary folder is
// used. Build and run with test/data_dir_test.cmd.
#include "core/data_dir_win.h"
#include <cstdio>
#include <fstream>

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

int main() {
    const fs::path before = fs::current_path();
    const fs::path t = fs::temp_directory_path() / (L"cinder-data-dir-test-" + std::to_wstring(GetCurrentProcessId()));
    if (!fs::create_directory(t)) return printf("cannot make a new temporary folder\n"), 1;
    const fs::path one = t / "one", two = t / "two", made = t / "new" / "Cinder", file = t / "file";
    fs::create_directory(one);
    fs::create_directory(two);
    std::ofstream(file) << "a file";

    check("an absolute folder is made and used", plat::usable_data_dir(made) == made && is_empty_folder(made));
    check("one that is there is used, nothing is left in it", plat::usable_data_dir(one) == one && is_empty_folder(one));
    check("a file is refused and stays", plat::usable_data_dir(file).empty() && fs::file_size(file) == 6);
    check("a folder below a file is refused", plat::usable_data_dir(file / "Cinder").empty());

    for (const wchar_t* relative : {L"data", L".\\data", L"..\\data", L""}) {
        for (const fs::path& at : {one, two}) {
            fs::current_path(at);
            check("a relative folder is refused wherever Discord runs", plat::usable_data_dir(relative).empty());
        }
    }
    fs::current_path(before);
    // (only looked at: a mistake here would make a folder outside the temporary one)
    check("a path without a drive, or without its root, is relative too", !fs::path(L"\\data").is_absolute() && !fs::path(L"C:data").is_absolute());
    check("and none was made", is_empty_folder(one) && is_empty_folder(two) && !fs::exists(t / "data"));

    for (const fs::path& p : {file, made, t / "new", one, two, t}) {   // (each one by name, and only if empty)
        std::error_code ec;
        if (!fs::remove(p, ec)) check("cleaned up", false);
    }
    printf(failed ? "%d failed\n" : "data_dir_test: ok\n", failed);
    return failed != 0;
}
