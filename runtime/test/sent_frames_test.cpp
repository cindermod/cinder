// core/sent_frames.h: a changed frame stays where it is for a while after it was sent, and is overwritten when it goes.
// Run from runtime/: test\sent_frames_test.cmd  or  sh test/sent_frames_test.sh
#include "core/sent_frames.h"
#include <cstdio>
#include <cstdlib>
#include <new>

// The memory of one frame is looked at when it is given back.
static const char* g_watched = nullptr;
static size_t g_watched_size = 0;
static int g_gone = 0, g_gone_wiped = 0;
void* operator new(size_t n) {
    if (void* p = std::malloc(n ? n : 1)) return p;
    throw std::bad_alloc();
}
void operator delete(void* p) noexcept {
    if (p && p == g_watched) {
        bool zero = true;
        for (size_t i = 0; i < g_watched_size; i++) zero = zero && !g_watched[i];
        g_gone++;
        g_gone_wiped += zero;
        g_watched = nullptr;
    }
    std::free(p);
}
void operator delete(void* p, size_t) noexcept { operator delete(p); }

static int bad = 0, total = 0;
static void check(const char* name, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", name); bad += !ok; total++; }
static std::string frame(int i) { return "{\"op\":3,\"d\":{\"n\":" + std::to_string(i) + ",\"text\":\"" + std::string(100, 'x') + "\"}}"; }

int main() {
    SentFrames sent;
    const std::string* at[SentFrames::kKept];
    const char* text[SentFrames::kKept];
    for (size_t i = 0; i < SentFrames::kKept; i++) { at[i] = &sent.keep(frame((int)i)); text[i] = at[i]->data(); }
    bool same = true;
    for (size_t i = 0; i < SentFrames::kKept; i++) same = same && *at[i] == frame((int)i) && at[i]->data() == text[i];
    check("the last ones are where they were, as they were", same);
    g_watched = text[0];
    g_watched_size = at[0]->capacity();
    sent.keep(frame(100));
    check("the first one goes when there are too many, and is overwritten before", g_gone == 1 && g_gone_wiped == 1);
    same = true;
    for (size_t i = 1; i < SentFrames::kKept; i++) same = same && *at[i] == frame((int)i) && at[i]->data() == text[i];
    check("... also after the first one went", same);
    std::string old = frame(1);
    const size_t all = old.capacity();
    old.resize(20);   // made shorter: the rest is still in its memory
    SentFrames::wipe(old);
    check("... the end of a frame that was longer before too", old == std::string(all, '\0'));
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}
