// core/rich_span.h: which text belongs to the line a rich_text span's painter draws. Spans made up here.
#include "core/rich_span.h"
#include <cstdio>
#include <cstring>
#include <string>

static int g_fail = 0;
static void check(const char* what, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", what); g_fail += !ok; }

struct Layout {   // an Arc<LineLayout>: two counts, then the layout with its text length at +0x18
    alignas(8) uint8_t arc[0x80] = {};
    explicit Layout(uint32_t len) { memcpy(arc + 0x10 + 0x18, &len, 4); }
    const uint8_t* get() const { return arc + 0x10; }
};
static void put(uint8_t* at, const void* p) { memcpy(at, &p, 8); }
static void put(uint8_t* at, size_t v) { memcpy(at, &v, 8); }

static const char TEXT[] = "one two three four five six";   // longer than a SmolStr keeps inside
struct Span {
    alignas(8) uint8_t b[0x80] = {};
    Span(uint32_t kind, const void* at10, const Layout* l) {
        memcpy(b + 8, &kind, 4);
        put(b + 0x10, at10);
        put(b + 0x20, l ? (const void*)l->arc : nullptr);
        b[0x28] = 24;
        put(b + 0x30, (const void*)TEXT);
        put(b + 0x38, strlen(TEXT));
    }
    std::string of(const uint8_t* layout) const {
        const uint8_t* t = nullptr;
        size_t n = 0;
        return rich_span_text(b, layout, &t, &n) ? std::string((const char*)t, n) : "-";
    }
};
static void part(uint8_t* at, const Layout& l, size_t start) { put(at, (const void*)l.arc); put(at + 8, start); }

int main() {
    Layout whole((uint32_t)strlen(TEXT)), one(4), two(4), rest(19), other(4);
    Span plain(1, nullptr, &whole);
    check("a plain span's line has the whole text", plain.of(whole.get()) == TEXT);
    check("another line isn't the span's", plain.of(other.get()) == "-");

    alignas(8) uint8_t list[0xb0] = {};
    part(list + 8, one, 0); part(list + 0x30, two, 4); part(list + 0x58, rest, 8);
    put(list + 0xa8, (size_t)3);
    Span parts(3, list, &whole);
    check("the first part", parts.of(one.get()) == "one ");
    check("a part in the middle", parts.of(two.get()) == "two ");
    check("the last part", parts.of(rest.get()) == "three four five six");
    check("no part: not the span's", parts.of(other.get()) == "-" && parts.of(whole.get()) == "-");

    alignas(8) uint8_t many[5 * 0x28] = {}, heap[0xb0] = {};
    for (int i = 0; i < 4; i++) part(many + i * 0x28, other, 0);
    part(many + 4 * 0x28, two, 4);
    put(heap + 8, (const void*)many); put(heap + 0x10, (size_t)5); put(heap + 0xa8, (size_t)5);
    check("a fifth part, in a list of its own", Span(3, heap, nullptr).of(two.get()) == "two ");

    part(list + 0x30, two, strlen(TEXT) - 3);
    check("a part past the end of the text is refused", parts.of(two.get()) == "-");
    part(list + 0x30, two, (size_t)-2);
    check("so is one that starts after it", parts.of(two.get()) == "-");
    part(list + 0x30, two, 4);
    check("put back, it is found again", parts.of(two.get()) == "two ");
    Layout none(0);
    part(list + 0x30, none, 4);
    check("a part without text", parts.of(none.get()) == "-");

    // the list's own numbers
    auto with = [&](size_t cap, size_t count) {
        put(heap + 0xa8, cap); put(heap + 0x10, count);
        return Span(3, heap, nullptr).of(two.get());
    };
    check("more parts than the list has room for", with(5, 6) == "-");
    check("more parts than a message can have", with((size_t)-1, kSpanPartsMax + 1) == "-");
    check("an empty list", with(5, 0) == "-");
    check("and the good list again", with(5, 5) == "two ");
    check("a list at an odd address", Span(3, heap + 1, nullptr).of(two.get()) == "-");

    // "a\xC3\xA9b": a part may not begin or end inside the two bytes of a character
    alignas(8) uint8_t l2[0xb0] = {};
    Layout cut(2);
    put(l2 + 0xa8, (size_t)1);
    Span accents(3, l2, nullptr);
    memcpy(accents.b + 0x28, "\x04" "a\xC3\xA9" "b", 5);
    part(l2 + 8, cut, 0);
    check("a part that ends inside a character", accents.of(cut.get()) == "-");
    part(l2 + 8, cut, 2);
    check("one that starts inside it", accents.of(cut.get()) == "-");
    part(l2 + 8, cut, 1);
    check("one that is exactly the character", accents.of(cut.get()) == "\xC3\xA9");
    check("no list", Span(3, nullptr, &whole).of(whole.get()) == "-");
    return g_fail != 0;
}
