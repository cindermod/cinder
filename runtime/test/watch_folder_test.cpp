// plat::watch_folder (core/platform.h) on a real folder. argv[1]: a new, empty folder of the test's own; what it makes stays there.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include "core/platform.h"
void vp_log(const char*, ...) {}
void cinder_exception_stopped(const void*) noexcept {}   // platform/linux/win32.cpp, which this test does without

static int all = 0, bad = 0;
static void check(const char* what, bool ok) {
    all++;
    if (!ok) bad++, printf("FAIL %s\n", what);
}
static std::atomic<int> g_changes{0}, g_over{0};
static bool wait_for(const std::atomic<int>& n, int more_than, int ms = 5000) {
    for (int i = 0; i < ms / 10 && n <= more_than; i++) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    return n > more_than;
}
// What happens in quick succession may be told once, so each step waits until it is quiet.
static int quiet() {
    for (int i = 0, n = -1; i < 20; i++) {
        if (n == g_changes) return n;
        n = g_changes;
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
    }
    return g_changes;
}

int main(int argc, char** argv) {
    namespace fs = std::filesystem;
    if (argc < 2 || !fs::is_directory(argv[1])) return printf("give it a new folder\n"), 2;
    const fs::path dir = fs::path(argv[1]) / "watched";
    fs::create_directory(dir);
    fs::create_directory(dir / "old");
    auto write = [](const fs::path& p, const char* text) { std::ofstream(p, std::ios::binary) << text; };
    write(dir / "old" / "a.ts", "1");
    plat::watch_folder(dir, [](bool over) { (over ? g_over : g_changes)++; });
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    check("nothing changed", g_changes == 0 && g_over == 0);
    int n = quiet();
    write(dir / "new.ts", "1");
    check("a new file", wait_for(g_changes, n));
    n = quiet();
    write(dir / "old" / "a.ts", "22");
    check("a file in a folder that was there", wait_for(g_changes, n));
    n = quiet();
    fs::create_directories(dir / "sub" / "deep");
    check("a new folder", wait_for(g_changes, n));
    n = quiet();
    write(dir / "sub" / "deep" / "b.ts", "1");
    check("a file in the new one", wait_for(g_changes, n));
#ifdef __linux__
    n = quiet();
    fs::permissions(dir / "new.ts", fs::perms::none);
    check("other permissions", wait_for(g_changes, n));
    fs::permissions(dir / "new.ts", fs::perms::owner_all);
#endif
    n = quiet();
    fs::rename(dir / "new.ts", dir / "other.ts");
    check("another name", wait_for(g_changes, n));
    n = quiet();
    fs::rename(dir / "other.ts", fs::path(argv[1]) / "out.ts");
    check("a file moved out", wait_for(g_changes, n));
#ifdef __linux__
    fs::create_directories(fs::path(argv[1]) / "elsewhere" / "ui");
    fs::create_directory(fs::path(argv[1]) / "far");
    write(fs::path(argv[1]) / "elsewhere" / "index.ts", "1");
    n = quiet();
    fs::create_directory_symlink(fs::path(argv[1]) / "elsewhere", dir / "link");
    check("a link to a folder", wait_for(g_changes, n));
    n = quiet();
    write(fs::path(argv[1]) / "elsewhere" / "index.ts", "2");
    check("a file in the folder that it leads to", wait_for(g_changes, n));
    n = quiet();
    write(fs::path(argv[1]) / "elsewhere" / "ui" / "a.ts", "1");
    check("... and further down", wait_for(g_changes, n));
    n = quiet();
    fs::create_directory_symlink(fs::path(argv[1]) / "far", fs::path(argv[1]) / "elsewhere" / "more");
    fs::create_directory_symlink(dir, fs::path(argv[1]) / "elsewhere" / "up");
    check("links in there", wait_for(g_changes, n));
    n = quiet();
    write(fs::path(argv[1]) / "far" / "a.ts", "1");
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    check("... aren't followed", g_changes == n);
    const fs::path desk = fs::path(argv[1]) / "desk";
    fs::create_directory(desk);
    write(desk / "single.ts", "1");
    n = quiet();
    fs::create_symlink("../desk/single.ts", dir / "single.ts");
    check("a link to a file", wait_for(g_changes, n));
    n = quiet();
    write(desk / "single.ts", "2");
    check("the file that it leads to", wait_for(g_changes, n));
    n = quiet();
    write(desk / "other.ts", "1");
    fs::rename(desk / "other.ts", desk / "another.ts");
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    check("... but nothing else beside that", g_changes == n);
    write(desk / "new.ts", "3");
    n = quiet();
    fs::rename(desk / "new.ts", desk / "single.ts");
    check("... another file in its place", wait_for(g_changes, n));
    n = quiet();
    write(desk / "single.ts", "4");
    check("... and a change of that one", wait_for(g_changes, n));
    n = quiet();
    fs::remove(desk / "single.ts");
    check("it is gone", wait_for(g_changes, n));
    n = quiet();
    write(desk / "single.ts", "5");
    check("... and back after a while", wait_for(g_changes, n));
    n = quiet();
    fs::rename(fs::path(argv[1]) / "elsewhere", fs::path(argv[1]) / "moved");
    check("the folder that a link leads to is moved", wait_for(g_changes, n));
    n = quiet();
    fs::rename(fs::path(argv[1]) / "moved", fs::path(argv[1]) / "elsewhere");
    check("... and back", wait_for(g_changes, n));
    n = quiet();
    write(fs::path(argv[1]) / "elsewhere" / "index.ts", "3");
    check("... and a change in it", wait_for(g_changes, n));
    fs::remove(dir / "single.ts");
    n = quiet();
    write(desk / "single.ts", "6");
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    check("no link, no look at that file", g_changes == n);
#endif
    n = quiet();
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    check("silent when nothing happens", g_changes == n && g_over == 0);
    std::atomic<int> none{0};
    plat::watch_folder(fs::path(argv[1]) / "missing", [&](bool over) { if (over) none++; });
    check("a folder that isn't there: over", wait_for(none, 0));
    printf("%d/%d passed\n", all - bad, all);
    fflush(stdout);
    std::_Exit(bad ? 1 : 0);   // (the watching threads go on)
}
