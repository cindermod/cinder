// How long the installer waits for Cinder's setup ("Cinder.exe --build-only"), and what it says meanwhile. No window, no
// process and no clock in here: installer/tests/wait_test.cpp has the cases.
#pragma once
#include <algorithm>
#include <string>

namespace setup {

// Without any sign of life for this long, the window stops waiting (the setup goes on). Generous on purpose: some steps
// report nothing until they are done, and a slow PC can need many minutes for one (the first start of Cinder.exe while a virus
// scanner reads it, reading and writing Discord's 500 MB on a hard disk). And --build-only itself waits up to 15 minutes, silently,
// for another Cinder to finish (launcher.lock, launcher/cinder.py single_instance): it has to be able to end by itself first.
constexpr unsigned long long kSilence = 20 * 60 * 1000;
// From here on "about 2 minutes" is wrong, and a step without news for this long is no proof that nothing is stuck.
constexpr unsigned long long kSlow = 5 * 60 * 1000;
// The most that counts between two looks: a PC that slept in between has not waited.
constexpr unsigned long long kLook = 5 * 1000;

enum class Now {
    kWait,         // it runs, and there was news lately
    kBackground,   // it runs, without news for kSilence: it may take as long as it wants, but nobody has to watch
    kReady,        // it ended with 0
    kNot,          // it ended with something else. Only then can anything have failed.
};

// Said while Cinder looks through a Discord that no patch map fits. The same words are in install.ps1 ($ScanNote).
constexpr wchar_t kScanNote[] =
    L"Cinder doesn't know this Discord version yet, so it has to look through it first. That can take 10 minutes or more and needs a few GB of free memory.";

// detail: the start of progress-detail.txt (patcher/progress_text.py ScanReport). Its first record is "scan", with a 0 at the end when
// Cinder really looks, and a 1 when it takes what it found before. With a patch map there is none.
inline bool scans(const std::string& detail) {
    if (detail.compare(0, 5, "scan\t") != 0) return false;
    size_t end = detail.find('\n');
    if (end == std::string::npos) return false;   // (still being written)
    if (detail[end - 1] == '\r') end--;
    return detail.compare(end - 2, 2, "\t0") == 0;
}

class Wait {
    unsigned long long last_, all_ = 0, silent_ = 0;
    std::string news_;
public:
    explicit Wait(unsigned long long now) : last_(now) {}

    // now: milliseconds. news: whatever changes while the setup gets on. code: what it ended with, only looked at when it has.
    Now look(unsigned long long now, const std::string& news, bool ended, unsigned long code) {
        unsigned long long d = now > last_ ? std::min(now - last_, kLook) : 0;
        last_ = now;
        all_ += d;
        silent_ = news == news_ ? silent_ + d : 0;
        news_ = news;
        if (ended) return code ? Now::kNot : Now::kReady;
        return silent_ >= kSilence ? Now::kBackground : Now::kWait;
    }

    // step: the launcher's own words for what it does (empty: none yet)
    std::wstring says(const std::wstring& step, int percent, bool scan = false) const {
        std::wstring s = L"Setting up Cinder for Discord";
        if (all_ < kSlow) s += scan ? L"" : L" (about 2 minutes)";   // (kScanNote says how long a scan takes)
        else if (silent_ < kSlow) s += L". This PC takes longer than most, but nothing is stuck";
        else s += L". This step takes long on this PC";
        s = step.empty() ? s + L"..." : s + L". " + step + L" (" + std::to_wstring(percent) + L"%)";
        return scan ? s + L"\n" + kScanNote : s;
    }
};

// What a setup that failed means. code: launcher/cinder.py main(); version: of Discord, empty when it isn't known.
inline std::wstring failed_says(unsigned long code, const std::wstring& version, const std::wstring& log) {
    if (code == 2)   // launcher/updater.py EXIT_REPORTED: the patcher can't do this Discord, and gives the same answer every time
        return L"!Cinder is installed, but it can't work with " + (version.empty() ? std::wstring(L"this version of Discord") : L"Discord " + version) +
               L" yet. Discord itself still opens without Cinder. Install a newer Cinder once there is one. Details: " + log;
    return L"!Cinder is installed, but setup for Discord failed. Select Repair / Update to retry. See " + log;
}

}  // namespace setup
