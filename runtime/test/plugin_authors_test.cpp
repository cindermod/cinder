// The Discord ids of a plugin's authors (core/plugin_authors.h). Run from runtime/: sh test/plugin_authors_test.sh, or
// test\plugin_authors_test.cmd.
#include <cstdio>
#include "core/plugin_authors.h"

static int g_failed = 0, g_count = 0;
static void check(const char* what, bool ok) {
    g_count++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

int main() {
    using nlohmann::json;
    using Ids = std::vector<uint64_t>;
    const uint64_t alice = 100000000000000001ull;
    check("an id", parse_author_id("100000000000000001") == alice);
    check("17 digits and the largest number that fits", parse_author_id("10000000000000001") == 10000000000000001ull && parse_author_id("18446744073709551615") == UINT64_MAX);
    for (const char* bad : {"", "0", "123", "1000000000000001", "18446744073709551616", "99999999999999999999", "100000000000000000001", "00000000000000000001",
                            "-10000000000000001", "+10000000000000001", " 10000000000000001", "10000000000000001 ", "10000000000000001n", "1e0000000000000001", "10000000000000001/../x"})
        check(bad, parse_author_id(bad) == 0);

    auto read = [](const char* text, size_t count) { return read_author_ids(json::parse(text), count); };
    check("each author's own", read(R"({"authorIds": ["", "100000000000000001"]})", 2) == Ids{0, alice});
    check("none given", read("{}", 2) == Ids{0, 0});
    check("no authors", read(R"({"authorIds": ["100000000000000001"]})", 0).empty());
    check("another number of ids than authors: none", read(R"({"authorIds": ["100000000000000001"]})", 2) == Ids{0, 0} && read(R"({"authorIds": ["100000000000000001", ""]})", 1) == Ids{0});
    check("one of another type is none, the others stay", read(R"({"authorIds": [100000000000000001, null, {}, "100000000000000001"]})", 4) == Ids{0, 0, 0, alice});
    check("a list of another type is none", read(R"({"authorIds": "100000000000000001"})", 1) == Ids{0} && read(R"({"authorIds": {"0": "1"}})", 1) == Ids{0} && read("[]", 1) == Ids{0});

    check("the profile's address", author_profile_url(alice) == "https://discord.com/users/100000000000000001" && author_profile_url(0).empty());
    check("a link gives back its plugin and author", is_author_link(author_link(300, 7)) && author_link_plugin(author_link(300, 7)) == 300 && author_link_author(author_link(300, 7)) == 7);
    check("... also the largest, within the 48 bits", author_link_plugin(author_link(0xffffff, 0xffff)) == 0xffffff && author_link_author(author_link(0xffffff, 0xffff)) == 0xffff &&
                                                          author_link(0xffffff, 0xffff) < 1ull << 48);
    check("... and is none when it doesn't fit", author_link(1u << 24, 0) == 0 && author_link(0, 1u << 16) == 0);
    check("the banner's credits are no authors", !is_author_link(0) && !is_author_link(3));
    const std::vector<const char*> names = {"Alice", "Bob", "Carol", "a name that is longer than the line", "Eve"};
    check("names go on one line while they fit", authors_on_line(names, 0, 12) == 2 && authors_on_line(names, 2, 12) == 1 && authors_on_line(names, 0, 1000) == 5);
    check("... at least one, so it comes to an end", authors_on_line(names, 3, 12) == 1 && authors_on_line(names, 4, 0) == 1 && authors_on_line(names, 5, 12) == 0);

    // ---- what a user plugin says about itself, next to Cinder's own words
    auto is = [](const char* what, const std::string& got, const std::string& want) {
        check(what, got == want);
        if (got != want) printf("    want %s\n    got  %s\n", want.c_str(), got.c_str());
    };
    is("ordinary names stay", plugin_notes::short_text("Alice O'Neil (she/her) #1", 60, 0), "Alice O'Neil (she/her) #1");
    is("... in any script", plugin_notes::short_text("Jos\u00e9 \u5f20\u4f1f \u05d0\u05d1 \u0928\u093f", 60, 0), "Jos\u00e9 \u5f20\u4f1f \u05d0\u05d1 \u0928\u093f");
    is("... and emojis whole", plugin_notes::short_text("\U0001f469\u200d\U0001f4bb \u2764\ufe0f\u200d\U0001f525", 60, 0), "\U0001f469\u200d\U0001f4bb \u2764\ufe0f\u200d\U0001f525");
    is("200 line breaks are one space", plugin_notes::short_text("Alice" + std::string(200, '\n') + "Bob", 60, 0), "Alice Bob");
    is("every other break and control character too", plugin_notes::short_text("a\r\nb\tc\xc2\x85" "d\u2028e\u2029f\x01g\x7fh\u3000i\u2800j\u00a0k", 60, 0), "a b c d e f g h i j k");
    is("... also a zero in the middle", plugin_notes::short_text(std::string("a\0b", 3), 60, 0), "a b");
    is("none at the ends", plugin_notes::short_text("\n\n Alice \u2003\n", 60, 0), "Alice");
    is("nothing that turns the text around", plugin_notes::short_text("\u202egnp.\u202c \u2066x\u2069 \u200ey\u200f\u061c", 60, 0), "gnp. x y");
    is("nothing invisible", plugin_notes::short_text("A\u200bl\u2060i\ufeffc\u00ade\U000e0041\u3164\u115f\u200d\ufe0f", 60, 0), "Alice");
    is("joiners don't pile up", plugin_notes::short_text("\u0645\u200c\u200c\u200c\u0645", 60, 0), "\u0645\u200c\u0645");
    is("... nor do selectors", plugin_notes::short_text("\u2764\ufe0f\ufe0f\ufe0f\u200d\ufe0f\u200dx", 60, 0), "\u2764\ufe0f\u200dx");
    is("three marks on a character, not a tower", plugin_notes::short_text("a\u0301\u0301\u0301\u0301\u0301\u0301b\u0301", 60, 0), "a\u0301\u0301\u0301b\u0301");
    auto times = [](const char* s, int n) { std::string out; while (n--) out += s; return out; };
    is("... in other scripts too", plugin_notes::short_text("A" + times("\u08f0", 50), 60, 0), "A" + times("\u08f0", 3));
    for (const char* mark : {"\u0730", "\u07eb", "\u0816", "\u082d", "\u08d3", "\u0951", "\u0f8d", "\u0fbc", "\u1cd0", "\u1ced", "\u1cf9", "\u2de0", "\u3099", "\ua66f", "\ua8f1"})
        is("... each of them", plugin_notes::short_text("A" + times(mark, 50), 60, 0), "A" + times(mark, 3));
    for (const char* letter : {"\u081a", "\u0824", "\u0828", "\u1ce9", "\u1cee", "\u1cf5"})
        is("... letters between them stay", plugin_notes::short_text(times(letter, 9), 60, 0), times(letter, 9));
    const char* burmese = "\u1019\u103c\u103d\u103e\u1031\u1037 \u1000\u103b\u103d\u1014\u103a";
    is("Burmese keeps all its signs", plugin_notes::short_text(burmese, 60, 0), burmese);
    for (const char* sign : {"\u102d", "\u103e", "\u1056", "\u105e", "\u1064", "\u106d", "\u1071", "\u108d", "\u108f", "\u109d", "\ua9e5", "\uaa7b"})
        is("... but it is no tower either", plugin_notes::short_text("\u1019" + times(sign, 57), 60, 0), "\u1019" + times(sign, 8));
    is("... nor with accents between them", plugin_notes::short_text("\u1019" + times("\u102d\u0301", 50) + "\u1000\u102d", 60, 0),
       "\u1019" + times("\u102d\u0301", 3) + times("\u102d", 2) + "\u1000\u102d");
    is("keycaps, copyright and registered keep their selector", plugin_notes::short_text("1\ufe0f\u20e3 #\ufe0f\u20e3 *\ufe0f\u20e3 \u00a9\ufe0f \u00ae\ufe0f", 60, 0), "1\ufe0f\u20e3 #\ufe0f\u20e3 *\ufe0f\u20e3 \u00a9\ufe0f \u00ae\ufe0f");
    is("... one, and no other joiner", plugin_notes::short_text("1\ufe0f\ufe0f\u200d2\u200d3 a\ufe0f", 60, 0), "1\ufe0f23 a");
    is("bytes that are no text", plugin_notes::short_text("a\xff" "b\xe2\x80", 60, 0), "a\ufffdb\ufffd\ufffd");
    is("exactly as long as it may be", plugin_notes::short_text(std::string(60, 'x'), 60, 0), std::string(60, 'x'));
    is("... with something after it that can't be seen", plugin_notes::short_text(std::string(60, 'x') + "\n\u200b", 60, 0), std::string(60, 'x'));
    is("cut after 60", plugin_notes::short_text(std::string(61, 'x'), 60, 0), std::string(60, 'x') + "...");
    std::string long_name, cut_name;
    for (int i = 0; i < 100; i++) long_name += "\U0001f525";
    for (int i = 0; i < 60; i++) cut_name += "\U0001f525";
    is("... between two characters, never in one", plugin_notes::short_text(long_name, 60, 0), cut_name + "...");
    is("no space before the dots", plugin_notes::short_text("aaaa bbbb", 5, 0), "aaaa...");
    is("lines stay lines where some are allowed", plugin_notes::short_text("One\u200b\ntwo\u202e  x", 300, 4), "One\ntwo  x");
    is("a name of nothing", plugin_notes::short_name("\n\u200b"), "?");
    check("a description of nothing", plugin_notes::short_text("\u200b\n", 300, 0).empty());

    json p = {{"authors", {"Alice\n\n\n(checked)", "Bob\u202e"}}, {"authorIds", {"", "100000000000000001"}}};
    ShownAuthors a = read_authors(p, true);
    check("a user plugin's authors are cleaned", a.names == std::vector<std::string>{"Alice (checked)", "Bob"} && a.ids == Ids{0, alice} && a.more == 0);
    check("Cinder's own stay as they are", read_authors(p, false).names[0] == "Alice\n\n\n(checked)");
    p = {{"authors", json::array()}, {"authorIds", json::array()}};
    for (int i = 0; i < 300; i++) { p["authors"].push_back("A" + std::to_string(i)); p["authorIds"].push_back(std::to_string(alice + i)); }
    a = read_authors(p, true);
    check("20 of 300 authors, each with its own id", a.names.size() == 20 && a.ids.size() == 20 && a.more == 280 && a.names[19] == "A19" && a.ids[19] == alice + 19);
    a = read_authors(p, false);
    check("... all of Cinder's own", a.names.size() == 300 && a.ids.size() == 300 && a.more == 0);
    bool threw = false;
    try { read_authors(json::parse(R"({"authors": ["A", 1]})"), true); } catch (const json::exception&) { threw = true; }
    check("a name that isn't text is refused, as before", threw);
    printf("%d/%d passed\n", g_count - g_failed, g_count);
    return g_failed != 0;
}
