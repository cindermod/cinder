// core/typing_runs.h: the bold run of "A, B, and N others are typing..." cut into names.
//   test\typing_runs_test.cmd (Windows), sh test/typing_runs_test.sh (elsewhere)
#include "core/typing_runs.h"
#include "core/image_policy.h"
#include "core/session_marker.h"
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) { g_checks++; if (!ok) { g_failed++; printf("FAIL %s\n", what); } }

static int g_alloc = 0, g_freed = 0;
static size_t g_freed_size = 0;
static bool g_no_memory = false;
static void* alloc(size_t align, size_t size) {
    if (g_no_memory || align != 4) return nullptr;
    g_alloc++;
    return malloc(size);
}
static void dealloc(void* p, size_t size, size_t align) { if (align == 4) { g_freed++; g_freed_size = size; } free(p); }

struct Line {
    typing_runs::Vec v{};
    Line(size_t cap, std::vector<uint32_t> lens) {
        v = {cap, (uint8_t*)malloc(cap * typing_runs::kRun), lens.size()};
        memset(v.ptr, 0xEE, cap * typing_runs::kRun);
        for (size_t i = 0; i < lens.size(); i++) {
            memset(v.ptr + i * typing_runs::kRun, (int)i + 1, typing_runs::kRun);   // which run it came from
            memcpy(v.ptr + i * typing_runs::kRun + typing_runs::kRunLen, &lens[i], 4);
        }
    }
    ~Line() { free(v.ptr); }
    Line(const Line&) = delete;
    std::string cut(const std::string& t) const {   // the text of each run, with where its style came from
        std::string out;
        size_t off = 0;
        for (size_t i = 0; i < v.len; i++) {
            uint32_t n;
            memcpy(&n, v.ptr + i * typing_runs::kRun + typing_runs::kRunLen, 4);
            out += "[" + std::to_string(v.ptr[i * typing_runs::kRun]) + ":" + t.substr(off, n) + "]";
            off += n;
        }
        return off == t.size() ? out : out + " wrong length";
    }
};
static typing_runs::Names of(const std::string& a, const std::string& b) { return {(uint32_t)a.size(), 1, (uint32_t)b.size(), 2}; }
static bool split(const std::string& t, Line& l, typing_runs::Names n = of("Ada", "Bob")) { return typing_runs::split(t, l.v, n, alloc, dealloc); }
static std::string after(const std::string& a, const std::string& b, const std::string& bold, size_t cap = 4) {
    std::string t = bold + " are typing...";
    Line l(cap, {(uint32_t)bold.size(), 14});
    split(t, l, of(a, b));
    return l.cut(t);
}

int main() {
    check(after("Ada", "Bob", "Ada, Bob, and 2 others") == "[1:Ada][1:, ][1:Bob][1:, and 2 others][2: are typing...]", "two names and the rest");
    check(g_alloc == 1 && g_freed == 1 && g_freed_size == 4 * typing_runs::kRun, "a small array is replaced once, the old one freed with its size");
    check(after("Ada", "Bob", "Ada, Bob, and 12 others", 8) == "[1:Ada][1:, ][1:Bob][1:, and 12 others][2: are typing...]" && g_alloc == 1 && g_freed == 1,
          "with room enough nothing is allocated");
    check(after("Ada, Jr", "Bob", "Ada, Jr, Bob, and 2 others") == "[1:Ada, Jr][1:, ][1:Bob][1:, and 2 others][2: are typing...]", "a comma in the first name");
    check(after("Ada", "Jr, Bob", "Ada, Jr, Bob, and 2 others") == "[1:Ada][1:, ][1:Jr, Bob][1:, and 2 others][2: are typing...]", "the same text, a comma in the second");
    check(after("Ada", "Bob, and 3 others", "Ada, Bob, and 3 others, and 2 others") == "[1:Ada][1:, ][1:Bob, and 3 others][1:, and 2 others][2: are typing...]", "a second name that looks like the end");
    check(after("Bob", "Bob", "Bob, Bob, and 2 others") == "[1:Bob][1:, ][1:Bob][1:, and 2 others][2: are typing...]", "twice the same name");
    check(after("Ada", "Bobby", "Ada, Bob, and 2 others") == "[1:Ada, Bob, and 2 others][2: are typing...]", "names that don't fit the text: left alone");
    check(after("Ada", "Bob", "Ada, Jr, Bob, and 2 others") == "[1:Ada, Jr, Bob, and 2 others][2: are typing...]", "nor these");
    {   // Avatars, made of the same parts as a real mark (core/inline_icons.cpp, in_text).
        auto mark = [](char slot, uint32_t id) {
            return "\xE2\x80\x87\xF3\xA0\x84" + std::string(1, slot) + session_marker::tag(session_marker::Image) + image_policy::encode(id) + "\xE2\x80\x83";
        };
        const std::string a = mark('\x81', 1) + "Ada", b = mark('\x82', 2) + "Zo\xC3\xAB";
        check(a.size() == 125 + 3 && b.size() == 125 + 4, "a mark is 125 bytes long");
        const std::string bold = a + ", " + b + ", and 2 others", plain = "[1:" + bold + "][2: are typing...]";
        check(after(a, b, bold) == "[1:" + a + "][1:, ][1:" + b + "][1:, and 2 others][2: are typing...]", "marks stay with their names");
        for (int da = -1; da <= 1; da++) for (int db = -1; db <= 1; db++)
            if (da || db) check(after(std::string(a.size() + da, 'x'), std::string(b.size() + db, 'x'), bold) == plain, "a length that is one byte off colours nothing");
    }
    {
        typing_runs::Names n;
        check(typing_runs::read_names("7,-1,3,255", &n) && n.first == 7 && n.first_rgb == -1 && n.second == 3 && n.second_rgb == 255, "the plugin's answer");
        for (const char* bad : {"", "7", "7,1,3", "7,1,3,", "0,1,3,1", "7,1,-3,1", "7,x,3,1", "7,1,3,1,1", "7,1,3,99999999", ",1,3,1", "7,-,3,1", "4294967299,1,3,1"})
            check(!typing_runs::read_names(bad, &n), bad);
    }

    std::string whole = "Ada, Bob, and 2 others are typing...";
    {
        Line l(4, {22, 14});
        check(split(whole, l) && !split(whole, l) && l.v.len == 5, "painted again: not cut again");
    }
    for (auto& t : {std::string("Several people are typing..."), std::string("Ada and Bob are typing..."), std::string(", Bob, and 2 others are typing..."),
                    std::string("Ada, , and 2 others are typing..."), std::string("Ada, Bob, and x others are typing..."), std::string("Ada, Bob, and  others are typing..."),
                    std::string(" others are typing..."), std::string(" are typing...")}) {
        Line l(4, {(uint32_t)(t.size() - 14), 14});
        check(!split(t, l) && l.v.len == 2, t.c_str());
    }
    {
        Line three(4, {3, 19, 14}), wrong(4, {21, 15}), one(4, {36});
        check(!split(whole, three) && !split(whole, wrong) && !split(whole, one), "other runs than Phoenix's two");
        Line odd(4, {22, 14});
        odd.v.cap = 1;
        check(!split(whole, odd), "a capacity smaller than the length");
        g_no_memory = true;
        Line l(2, {22, 14});
        check(!split(whole, l) && l.v.len == 2 && l.v.cap == 2 && l.cut(whole) == "[1:Ada, Bob, and 2 others][2: are typing...]", "no memory: as before");
    }
    printf("typing_runs_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
