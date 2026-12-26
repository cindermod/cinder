// core/utf8_text.h: text cut and repaired before it goes to Phoenix.
#include "core/utf8_text.h"
#include "core/http_url.h"   // text_ok: valid UTF-8 without control characters
#include <cstdio>
#include "json.hpp"

static int bad = 0, total = 0;
static void check(const char* what, const std::string& got, const std::string& want) {
    total++;
    if (got != want) { bad++; printf("FAIL %s\n    got %s\n", what, got.c_str()); }
    else printf("PASS %s\n", what);
}
static void check(const char* what, bool ok) { check(what, ok ? "yes" : "no", "yes"); }

int main() {
    const std::string fire = "\xF0\x9F\x94\xA5", e = "\xC3\xA9", fffd = "\xEF\xBF\xBD";
    check("short text is left alone", utf8_cut("abc", 3), "abc");
    check("cut between characters", utf8_cut("abc" + fire, 7), "abc" + fire);
    for (size_t n = 3; n < 7; n++) check("an emoji at the cut goes whole", utf8_cut("abc" + fire + "d", n), "abc");
    check("plain substr would break it", !text_ok(("abc" + fire).substr(0, 5)));
    check("nothing fits", utf8_cut(fire, 2), "");

    check("half an emoji from JS", utf8_from_js("a\xED\xA0\xBD" "b"), "a" + fffd + "b");
    check("two halves the wrong way round", utf8_from_js("\xED\xB4\xA5\xED\xA0\xBD"), fffd + fffd);
    check("Korean text starts with the same byte and stays", utf8_from_js("\xED\x95\x9C\xEA\xB8\x80"), "\xED\x95\x9C\xEA\xB8\x80");
    check("other text stays", utf8_from_js("a" + e + fire), "a" + e + fire);
    check("the byte at the end", utf8_from_js("a\xED"), "a\xED");

    using nlohmann::json;
    check("nlohmann refuses half a pair", json::parse(R"(["a\ud83d"])", nullptr, false).is_discarded());
    check("... and takes it repaired", json::parse(json_from_js(R"(["a\ud83d"])"), nullptr, false) == json::array({"a" + fffd}));
    check("a whole pair stays", json_from_js(R"("\ud83d\udd25")"), R"("\ud83d\udd25")");
    check("a high half before a whole pair", json_from_js(R"("\ud83d\ud83d\udd25")"), R"("\ufffd\ud83d\udd25")");
    check("a low half", json_from_js(R"("\udd25x")"), R"("\ufffdx")");
    check("a written backslash is not an escape", json_from_js(R"("\\ud83d")"), R"("\\ud83d")");
    check("other escapes and a short end", json_from_js(R"("\n\"\u00e9\ud8)"), R"("\n\"\u00e9\ud8)");

    check("a NUL is left out of JSON", json_without_nul(R"({"n":"\u0000A\u0000\u0000lice\u0000","m":"\n\u0001\u00000"})"), R"({"n":"Alice","m":"\n\u00010"})");
    check("a text of nothing else", json_without_nul(R"("\u0000")"), R"("")");
    check("written backslashes are not an escape", json_without_nul(R"(["\\u0000","\\\u0000","\u0000\\u0000"])"), R"(["\\u0000","\\","\\u0000"])");
    check("without one it stays", json_without_nul(R"(["a\\","u0000"])"), R"(["a\\","u0000"])");
    json some = json::array();
    for (int i = 0; i < 3000; i++) {
        some.push_back(std::string("\\") + (i % 3 ? std::string(1, '\0') : "\"") + std::to_string(i) + (i % 5 ? "\\u0000" : "\n"));
    }
    json clean = some;
    for (json& t : clean) { std::string v = t.get<std::string>(); std::erase(v, '\0'); t = v; }
    check("the same as leaving it out of the parsed texts", json_without_nul(some.dump()), clean.dump());

    check("log line cut in a character", utf8_repair("x" + fire.substr(0, 2)), "x" + fffd + fffd);
    check("good text", utf8_repair("a" + e + fire + "\xED\x95\x9C"), "a" + e + fire + "\xED\x95\x9C");
    std::string all;
    for (int i = 1; i < 256; i++) for (int k : {0x41, 0x80, 0xBF, 0xED}) { all += (char)i; all += (char)k; all += (char)0x9F; }
    std::string fixed = utf8_repair(all), plain;
    for (char c : fixed) if ((unsigned char)c >= 0x20 && c != 0x7f) plain += c;
    check("every kind of broken byte ends as valid text", text_ok(plain));
    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
