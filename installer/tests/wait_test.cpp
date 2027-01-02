// How long CinderInstaller.exe waits for Cinder's setup, and what it says meanwhile (installer\wait.h). Made-up times:
// no window, no process, and no file is read or written.
//   installer\tests\wait_test.cmd
#include "../wait.h"
#include <cstdio>

using setup::Now;
constexpr unsigned long long kMinute = 60 * 1000;
constexpr unsigned long kRuns = 259;   // what GetExitCodeProcess says while it runs (STILL_ACTIVE)
int fails = 0;
void check(const char* name, bool ok) {
    printf("%s: %s\n", ok ? "PASS" : "FAIL", name);
    fails += !ok;
}

struct Run {
    unsigned long long t = 1000;
    setup::Wait w{t};
    int n = 0;
    // Looks every 300 ms for that long; every: how often there is news (0: never). What the first look said that wasn't "wait".
    Now go(unsigned long long ms, unsigned long long every) {
        for (unsigned long long end = t + ms, next = t + every; t < end;) {
            t += 300;
            if (every && t >= next) { n++; next = t + every; }
            if (Now now = w.look(t, std::to_string(n), false, kRuns); now != Now::kWait) return now;
        }
        return Now::kWait;
    }
    Now end(unsigned long code) { return w.look(t += 300, std::to_string(n), true, code); }
    bool says(const wchar_t* part) const { return w.says(L"Looking", 40).find(part) != std::wstring::npos; }
};

int main() {
    {
        Run r;
        check("it ends well", r.go(2 * kMinute, 5000) == Now::kWait && r.end(0) == Now::kReady);
    }
    for (unsigned long code : {1ul, 2ul, 3ul, 8ul, kRuns}) {
        Run r;
        check("it ends with something else", r.go(kMinute, 5000) == Now::kWait && r.end(code) == Now::kNot);
    }
    {
        Run r;
        check("it runs and gets on: no limit", r.go(3 * 60 * kMinute, 10 * kMinute) == Now::kWait && r.end(0) == Now::kReady);
    }
    {
        Run r;
        check("nothing for 15 minutes, which it may wait for another Cinder", r.go(15 * kMinute + 30000, 0) == Now::kWait);
        check("then it ends by itself", r.end(1) == Now::kNot);
    }
    {
        Run r;
        r.go(10 * kMinute, 5000);
        check("nothing for 20 minutes: in the background, not failed", r.go(21 * kMinute, 0) == Now::kBackground);
    }
    {
        Run r;
        r.go(19 * kMinute, 0);
        r.n++;
        check("news just before that: the wait starts again", r.go(19 * kMinute, 0) == Now::kWait);
    }
    {
        Run r;
        r.go(21 * kMinute, 0);
        check("it ends in the very look that would give up", r.end(0) == Now::kReady);
    }
    {
        Run r;
        r.go(kMinute, 5000);
        r.t += 9 * 60 * kMinute;
        check("the PC slept: that is no silence", r.go(kMinute, 0) == Now::kWait && r.says(L"about 2 minutes"));
    }
    {
        Run r;
        r.go(4 * kMinute, 5000);
        check("4 minutes: about 2 minutes, with the step", r.says(L"about 2 minutes") && r.says(L"Looking (40%)"));
        r.go(2 * kMinute, 5000);
        check("6 minutes: slow, but not stuck", !r.says(L"2 minutes") && r.says(L"nothing is stuck") && r.says(L"Looking (40%)"));
        r.go(6 * kMinute, 0);
        check("no news for 6 minutes: not said any more", !r.says(L"2 minutes") && !r.says(L"stuck") && r.says(L"This step takes long"));
        r.n++;
        r.go(300, 0);
        check("news again", r.says(L"nothing is stuck"));
    }
    {
        using setup::scans;
        check("a scan has begun", scans("scan\t212\tMessages, Menus\t0\nlook\t1\t212\tx\ty\n") && scans("scan\t212\t-\t0\r\n"));
        check("no scan: what was found before, a line half written, nothing", !scans("scan\t212\tMenus\t1\n") && !scans("scan\t21") && !scans("scan\t210") && !scans("") && !scans("done\t1\t1\t-\t0\n"));
        const setup::Wait w(0);
        check("a scan isn't promised in 2 minutes", w.says(L"Looking", 40, true) == L"Setting up Cinder for Discord. Looking (40%)\n" + std::wstring(setup::kScanNote) && std::wstring(setup::kScanNote).find(L"10 minutes or more") != std::wstring::npos);
        check("only a scan says what it takes", w.says(L"Looking", 40).find(L"about 2 minutes") != std::wstring::npos && w.says(L"Looking", 40).find(L"GB") == std::wstring::npos);
    }
    check("before the first step", setup::Wait(0).says(L"", 0) == L"Setting up Cinder for Discord (about 2 minutes)...");
    {
        const auto cant = setup::failed_says(2, L"2.0.102350", L"C:\\x\\launcher.log"), other = setup::failed_says(1, L"2.0.102350", L"C:\\x\\launcher.log");
        const auto has = [](const std::wstring& s, const wchar_t* what) { return s.find(what) != std::wstring::npos; };
        check("this Discord can't be set up: which one, and nobody is sent to try again",
              has(cant, L"can't work with Discord 2.0.102350 yet") && !has(cant, L"to retry") && has(cant, L"newer Cinder"));
        check("any other failure: try again", has(other, L"Select Repair / Update to retry") && !has(other, L"yet"));
        check("without a version", has(setup::failed_says(2, L"", L"x"), L"can't work with this version of Discord yet"));
        check("both are red, and name the log", cant[0] == L'!' && other[0] == L'!' && has(cant, L"launcher.log") && has(other, L"launcher.log"));
    }
    printf("%d failed\n", fails);
    return fails;
}
