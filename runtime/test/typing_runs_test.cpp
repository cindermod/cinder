// core/typing_runs.h: the bold run of "A, B, and N others are typing..." cut into names.
//   test\typing_runs_test.cmd (Windows), sh test/typing_runs_test.sh (elsewhere)
#include "core/typing_runs.h"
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
static std::vector<std::string> g_names;
static bool is_name(std::string_view s) { for (auto& n : g_names) if (s == n) return true; return false; }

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
static bool split(const std::string& t, Line& l) { return typing_runs::split(t, l.v, is_name, alloc, dealloc); }
static std::string after(const std::string& bold, size_t cap = 4) {
    std::string t = bold + " are typing...";
    Line l(cap, {(uint32_t)bold.size(), 14});
    split(t, l);
    return l.cut(t);
}

int main() {
    check(after("Ada, Bob, and 2 others") == "[1:Ada][1:, ][1:Bob][1:, and 2 others][2: are typing...]", "two names and the rest");
    check(g_alloc == 1 && g_freed == 1 && g_freed_size == 4 * typing_runs::kRun, "a small array is replaced once, the old one freed with its size");
    check(after("Ada, Bob, and 12 others", 8) == "[1:Ada][1:, ][1:Bob][1:, and 12 others][2: are typing...]" && g_alloc == 1 && g_freed == 1,
          "with room enough nothing is allocated");
    check(after("Ada, and Co, Bob, and 2 others") != "" && after("A, and 3 others") == "[1:A, and 3 others][2: are typing...]", "one name: left alone");

    g_names = {"Ada, the first", "Bob"};
    check(after("Ada, the first, Bob, and 2 others") == "[1:Ada, the first][1:, ][1:Bob][1:, and 2 others][2: are typing...]", "a comma in the first name");
    g_names = {"Ada", "Bob, and 3 others"};
    check(after("Ada, Bob, and 3 others, and 2 others") == "[1:Ada][1:, ][1:Bob, and 3 others][1:, and 2 others][2: are typing...]", "a second name that looks like the end");
    g_names = {};
    check(after("Ada, the first, Bob, and 2 others") == "[1:Ada][1:, ][1:the first, Bob][1:, and 2 others][2: are typing...]", "nobody knows the names: the first comma");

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
