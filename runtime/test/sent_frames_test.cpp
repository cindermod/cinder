// core/sent_frames.h: a changed frame stays where it is for a while after it was sent, and is overwritten when it goes.
// Run from runtime/: test\sent_frames_test.cmd  or  sh test/sent_frames_test.sh
#include "core/sent_frames.h"
#include <cstdio>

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
    sent.keep(frame(100));
    same = true;
    for (size_t i = 1; i < SentFrames::kKept; i++) same = same && *at[i] == frame((int)i) && at[i]->data() == text[i];
    check("... also after the first one went", same);
    std::string old = frame(1);
    SentFrames::wipe(old);
    check("one that goes is overwritten", old == std::string(frame(1).size(), '\0'));
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}
