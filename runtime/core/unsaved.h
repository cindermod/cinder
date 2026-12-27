#pragma once
// Which of Cinder's files can't be written now, and when that has to be said. A switch that was clicked looks saved, so
// a disk that is full or a folder that nobody may write in must not stay a line in the log: Cinder's pages show a card
// while it lasts, and one message on the screen says that it began (ui/native_page.cpp).
// Header only and without anything of Cinder's: the writers call it, and their tests build with it as it is.
#include <atomic>
#include <cstdint>

namespace unsaved {
enum What { kSettings, kData, kCount };   // settings.json, datastore.json (what plugins keep)

// The first tries come after 0, 1 and 3 s: a file that another program holds for a moment is no news.
constexpr unsigned kTries = 3;

using Tell = void (*)(What what, bool failing);
inline std::atomic<bool> g_failing[kCount];
inline std::atomic<bool> g_refused{false};
inline std::atomic<Tell> g_tell{nullptr};

inline bool failing(What w) { return g_failing[w].load(std::memory_order_relaxed); }
// datastore.json could neither be read nor set aside, so nothing is written over it until Discord starts again.
inline bool data_refused() { return g_refused.load(std::memory_order_relaxed); }

inline void change(What w, bool now) {
    if (g_failing[w].exchange(now) == now) return;
    if (const Tell tell = g_tell.load()) tell(w, now);
}
// After each write of that file: how many failed in a row, 0 when it worked. Called with a lock held, so what listens
// must not wait for anything.
inline void tried(What w, unsigned failed) {
    if (!failed) change(w, false);
    else if (failed >= kTries) change(w, true);
}
inline void refuse_data() {
    g_refused = true;
    change(kData, true);
}
// Who says it. What fails already is told now.
inline void listen(Tell tell) {
    g_tell = tell;
    for (int w = 0; tell && w < kCount; w++) if (failing((What)w)) tell((What)w, true);
}

// A disk that is full on and off: one message in ten minutes for each file, and the good news only after a bad one.
class Said {
public:
    static constexpr uint64_t kAgain = 10 * 60 * 1000;
    // Whether this is to be said now.
    bool say(bool failing, uint64_t now) {
        if (!failing) return open_ ? (open_ = false, true) : false;
        if (at_ && now - at_ < kAgain) return false;
        at_ = now ? now : 1;
        return open_ = true;
    }
private:
    uint64_t at_ = 0;
    bool open_ = false;
};
}   // namespace unsaved
