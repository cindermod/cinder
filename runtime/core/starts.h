#pragma once
// Counts Discord starts that ended right away, so that Cinder can't keep Discord from opening: after
// two in a row Cinder sets nothing up, and Discord runs without it. The rules only, no system calls
// (core/starts.cpp has those); test/starts_test.cpp runs them.
//
// One small text file per Discord channel in Cinder's folder, a line per field. The launcher reads and
// deletes it too (launcher/cinder.py, runtime_off and forget_starts).
#include <cstdint>
#include <cstdlib>
#include <string>

namespace starts {
inline constexpr int kLimit = 2;            // as launcher/cinder.py's CRASH_LIMIT
inline constexpr uint32_t kGoodMs = 90000;  // as launcher/cinder.py's CONFIRM_SECS

struct State {
    std::string key;       // which Discord with which Cinder: another one starts from zero
    std::string session;   // the Windows sign-in of the last start
    int bad = 0;           // starts in a row that ended before they counted as good
    bool open = false;     // the last start hasn't been seen to end well (yet)
    bool off = false;      // Cinder stays off until Discord or Cinder changes, or the user tries again
};

inline std::string text(const State& s) {
    return "cinder-starts 1\nkey " + s.key + "\nsession " + s.session + "\nbad " + std::to_string(s.bad) +
           "\nopen " + (s.open ? "1" : "0") + "\noff " + (s.off ? "1" : "0") + "\n";
}

// A file that isn't ours, or is damaged, counts as none: it must never turn Cinder off.
inline State parse(const std::string& t) {
    State s;
    size_t at = 0;
    int line = 0, seen = 0;
    while (at < t.size()) {
        size_t e = t.find('\n', at);
        if (e == std::string::npos) return {};      // cut short
        std::string l = t.substr(at, e - at);
        at = e + 1;
        if (line++ == 0) {
            if (l != "cinder-starts 1") return {};
            continue;
        }
        size_t sp = l.find(' ');
        if (sp == std::string::npos) return {};
        const std::string k = l.substr(0, sp), v = l.substr(sp + 1);
        if (k == "key") s.key = v, seen |= 1;
        else if (k == "session") s.session = v, seen |= 2;
        else if (k == "bad") {
            if (v.empty() || v.size() > 4 || v.find_first_not_of("0123456789") != std::string::npos) return {};
            s.bad = std::atoi(v.c_str()), seen |= 4;
        } else if (k == "open" || k == "off") {
            if (v != "0" && v != "1") return {};
            (k == "open" ? s.open : s.off) = v == "1";
            seen |= k == "open" ? 8 : 16;
        }
    }
    return seen == 31 ? s : State{};
}

// A new start: what to write down before anything of Cinder's runs. If the result is off, Cinder
// must set nothing up.
inline State begin(const State& last, const std::string& key, const std::string& session) {
    State s{key, session, 0, true, false};
    if (last.key != key) return s;
    if (last.off) {
        s.off = true, s.open = false, s.bad = last.bad;
        return s;
    }
    // A start that a shutdown, a power cut or signing out ended says nothing about Cinder.
    if (last.session != session) return s;
    s.bad = last.bad + (last.open ? 1 : 0);
    if (s.bad >= kLimit) s.off = true, s.open = false;
    return s;
}

// An exit code that means a crash, as launcher/cinder.py's is_crash_exit: an NTSTATUS error or warning,
// abort() (3) or Rust's panic (101).
inline bool crash_exit(uint32_t code) { return code >= 0x80000000u || code == 3 || code == 101; }

// It ran long enough, or Discord ended by itself.
inline State good(State s) {
    s.open = false;
    s.bad = 0;
    return s;
}
}  // namespace starts
