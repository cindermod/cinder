// core/starts.cpp with real processes: which way of ending counts as a bad start. Built twice by
// test/starts_win_test.cmd: as the library (CINDER_LIB, in place of cindercore.dll) and as the program
// that loads it (in place of Discord.exe). Everything is in a folder of its own; no window opens.
#include <windows.h>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#ifdef CINDER_LIB
#include "core/starts_win.h"
void vp_log(const char*, ...) {}
void cinder_relaunch() { std::ofstream(_wgetenv(L"STARTS_DIR") + std::wstring(L"\\relaunched")) << 1; }

static HMODULE g_self;
extern "C" __declspec(dllexport) bool begin() { return starts_begin(_wgetenv(L"STARTS_DIR"), L"", g_self); }
extern "C" __declspec(dllexport) void on_purpose() { starts_ended(); }
BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) g_self = h;
    if (reason == DLL_PROCESS_DETACH) starts_process_ends();   // as vpcore.cpp
    return TRUE;
}
#else
namespace fs = std::filesystem;
static int g_failed = 0;
#define CHECK(x) do { if (!(x)) { printf("FAIL line %d: %s\n", __LINE__, #x); ++g_failed; } } while (0)

static std::string read(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    std::stringstream s;
    s << f.rdbuf();
    return s.str();
}

static std::wstring self() {
    wchar_t p[4096];
    return std::wstring(p, GetModuleFileNameW(nullptr, p, 4096));
}

// One start of "Discord". Leaves in the file "on" whether Cinder runs.
static int child(const std::string& how) {
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    HMODULE m = LoadLibraryW((fs::path(self()).parent_path() / L"starts_lib.dll").c_str());
    if (!m) return 99;
    const bool on = ((bool (*)())(void*)GetProcAddress(m, "begin"))();
    std::ofstream(fs::path(_wgetenv(L"STARTS_DIR")) / L"on") << on;
    if (how == "crash") *(volatile int*)nullptr = 1;
    if (how == "failfast") __fastfail(7);
    if (how == "abort") { _set_abort_behavior(0, _CALL_REPORTFAULT | _WRITE_ABORT_MSG); abort(); }
    if (how == "panic") ExitProcess(101);
    if (how == "kill") TerminateProcess(GetCurrentProcess(), 1);
    if (how == "on purpose") { ((void (*)())(void*)GetProcAddress(m, "on_purpose"))(); TerminateProcess(GetCurrentProcess(), 0); }
    if (how == "quit from a thread") {
        CreateThread(nullptr, 0, [](LPVOID) -> DWORD { ExitProcess(0); }, nullptr, 0, nullptr);
        Sleep(10000);
    }
    if (how == "long, then kill") { Sleep(1500); TerminateProcess(GetCurrentProcess(), 1); }
    return how == "quit with 1" ? 1 : 0;   // or "quit"
}

static fs::path g_dir;
static bool start(const std::string& how) {
    std::wstring cmd = L"\"" + self() + L"\" \"" + std::wstring(how.begin(), how.end()) + L"\"";
    STARTUPINFOW si{};
    si.cb = sizeof si;
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) { CHECK(!"started"); return false; }
    CHECK(WaitForSingleObject(pi.hProcess, 30000) == WAIT_OBJECT_0);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return read(g_dir / "on") == "1";
}
static void fresh() {
    fs::remove_all(g_dir);
    fs::create_directories(g_dir);
}

int main(int argc, char** argv) {
    if (argc > 1) return child(argv[1]);
    wchar_t tmp[MAX_PATH];
    GetTempPathW(MAX_PATH, tmp);
    g_dir = fs::path(tmp) / (L"cinder-starts-test-" + std::to_wstring(GetCurrentProcessId()));
    SetEnvironmentVariableW(L"STARTS_DIR", g_dir.c_str());
    const fs::path file = g_dir / "starts.txt";

    // these count: off at the third start, and it stays off
    for (const char* how : {"crash", "failfast", "abort", "panic", "kill"}) {
        fresh();
        SetEnvironmentVariableW(L"STARTS_TEST_AGAIN", nullptr);
        CHECK(start(how));
        CHECK(start(how));
        CHECK(!start("quit"));
        CHECK(!start("quit"));
        CHECK(read(file).find("\noff 1\n") != std::string::npos);
        if (g_failed) printf("  (after: %s)\n", how);
    }
    CHECK(!fs::exists(g_dir / "relaunched"));
    // "Try Cinder again"
    fresh();
    start("crash");
    start("crash");
    SetEnvironmentVariableW(L"STARTS_TEST_AGAIN", L"1");
    CHECK(!start("quit"));
    CHECK(fs::exists(g_dir / "relaunched") && !fs::exists(file));
    CHECK(start("quit"));
    SetEnvironmentVariableW(L"STARTS_TEST_AGAIN", nullptr);

    // these don't, however often
    for (const char* how : {"quit", "quit with 1", "quit from a thread", "on purpose", "long, then kill"}) {
        fresh();
        for (int i = 0; i < 4; i++) CHECK(start(how));
        CHECK(read(file).find("\nbad 0\nopen 0\noff 0\n") != std::string::npos);
        if (g_failed) printf("  (after: %s)\n", how);
    }
    // one good start in between
    fresh();
    CHECK(start("crash") && start("quit") && start("crash") && start("quit") && start("crash"));

    // a file that can't be written: nothing is counted, and Cinder runs
    fresh();
    fs::create_directory(file);
    for (int i = 0; i < 4; i++) CHECK(start("crash"));

    fs::remove_all(g_dir);
    printf(g_failed ? "%d checks failed\n" : "starts with real processes: ok\n", g_failed);
    return g_failed != 0;
}
#endif
