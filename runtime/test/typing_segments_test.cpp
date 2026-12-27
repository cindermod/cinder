// The parts of the typing bar's text on Linux (core/typing_segments.h): what is changed in them, and that every
// allocation is given back with the size it was made with.
//   sh test/typing_segments_test.sh   (from runtime/)
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>

#include "core/typing_segments.h"

using namespace typing_segments;

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static std::map<void*, size_t> g_live;
static int g_left = -1;   // allocations that still work (-1: all)
static void* alloc(size_t size, size_t) {
    if (g_left == 0) return nullptr;
    if (g_left > 0) g_left--;
    void* p = malloc(size);
    g_live[p] = size;
    return p;
}
static void dealloc(void* p, size_t size, size_t) {
    CHECK(g_live.count(p) && g_live[p] == size);
    g_live.erase(p);
    free(p);
}

struct Said { std::string text; bool bold; };
static Vec made(const std::vector<Said>& parts, size_t spare = 0) {
    Vec v{parts.size() + spare, (Part*)alloc((parts.size() + spare) * sizeof(Part), 8), 0};
    for (const Said& s : parts) make(&v.ptr[v.len++], s.text, s.bold, alloc);
    return v;
}
// "[A]" bold, plain as it is; frees everything.
static std::string shown(Vec& v) {
    std::string out;
    for (size_t i = 0; i < v.len; i++) {
        out += v.ptr[i].bold ? "[" + std::string(text(v.ptr[i])) + "]" : std::string(text(v.ptr[i]));
        drop(v.ptr[i], dealloc);
    }
    dealloc(v.ptr, v.cap * sizeof(Part), 8);
    CHECK(g_live.empty());
    return out;
}

int main() {
    const std::vector<Said> several = {{"Several people", true}, {" are typing...", false}};
    const std::string whole = "Alice, Bob, and 3 others are typing...";
    typing_runs::Names who{5, 0xff0000, 3, -1};
    {
        Vec v = made(several, 2);
        CHECK(usable(v) && is_several(v) && put_several(v, whole, &who, alloc, dealloc));
        CHECK(shown(v) == "[Alice], [Bob], and 3 others are typing...");
    }
    {   // who is who isn't clear: one bold part, as Phoenix's own
        Vec v = made(several);
        CHECK(put_several(v, whole, nullptr, alloc, dealloc));
        CHECK(shown(v) == "[Alice, Bob, and 3 others] are typing...");
        v = made(several);
        typing_runs::Names off{4, -1, 3, -1};
        CHECK(put_several(v, whole, &off, alloc, dealloc));
        CHECK(shown(v) == "[Alice, Bob, and 3 others] are typing...");
    }
    for (const std::string& bad : {std::string(), std::string(" are typing..."), std::string("Alice, Bob, and 3 others"), std::string("typing")}) {
        Vec v = made(several);
        CHECK(!put_several(v, bad, &who, alloc, dealloc));
        CHECK(shown(v) == "[Several people] are typing...");
    }
    for (const std::vector<Said>& other : {std::vector<Said>{{"Multiple people", true}, {" are typing...", false}},
                                           {{"Several people", false}, {" are typing...", false}}, {{"Alice", true}, {" is typing...", false}}, {{"Several people", true}}}) {
        Vec v = made(other);
        const std::string before = [&] { std::string s; for (const Said& p : other) s += p.bold ? "[" + p.text + "]" : p.text; return s; }();
        CHECK(!put_several(v, whole, &who, alloc, dealloc));
        CHECK(shown(v) == before);
    }
    for (int left = 0; left < 5; left++) {   // out of memory at each step: nothing changes, nothing is lost
        Vec v = made(several);
        g_left = left;
        CHECK(!put_several(v, whole, &who, alloc, dealloc));
        g_left = -1;
        CHECK(shown(v) == "[Several people] are typing...");
    }
    {
        Vec v = made({{"Alice", true}, {" is typing...", false}});
        CHECK(set_text(v.ptr[0], "(o) Alice", alloc, dealloc) && !set_text(v.ptr[1], "", alloc, dealloc));
        CHECK(shown(v) == "[(o) Alice] is typing...");
    }
    {   // not what Phoenix makes
        Vec v = made(several);
        Vec w = v;
        w.len = 3; CHECK(!usable(w)); w = v;
        w.len = 0; CHECK(!usable(w)); w = v;
        w.ptr = nullptr; CHECK(!usable(w));
        const Part keep = v.ptr[0];
        v.ptr[0].bold = 7; CHECK(!usable(v)); v.ptr[0] = keep;
        v.ptr[0].cap = 3; CHECK(!usable(v)); v.ptr[0] = keep;
        v.ptr[0].cap = (size_t)-1; CHECK(!usable(v)); v.ptr[0] = keep;   // (a String's empty niche)
        CHECK(usable(v));
        shown(v);
    }
    printf("typing_segments_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
