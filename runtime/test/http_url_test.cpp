// core/http_url.h's checks, as core/http.cpp uses them on the URL a "url:" HTTP handler gives
// (the JS side, js/cinder.js urlOk, mirrors them: test/httpurl_test.mjs). Run from runtime/:
//   test\http_url_test.cmd  or  sh test/http_url_test.sh
#include <cstdio>
#include <string>
#include "core/http_url.h"

static int fails = 0, total = 0;
static void check(const char* name, bool got, bool want) {
    total++;
    if (got != want) { fails++; printf("FAIL %s: got %d, want %d\n", name, got, want); }
    else printf("PASS %s\n", name);
}
using Pairs = std::vector<std::pair<std::string, std::string>>;
static bool parsed(const std::string& url) {
    Pairs p;
    size_t q = url.find('?');
    return url_ok(url) && parse_query(q == std::string::npos ? "" : url.substr(q), &p);
}

int main() {
    // paths
    check("an API path", url_ok("/channels/1/messages/search"), true);
    check("another host", url_ok("https://evil.test/x"), false);
    check("scheme-relative", url_ok("//evil.test/x"), false);
    check("relative", url_ok("relative"), false);
    check("..", url_ok("/x/../users/@me"), false);
    check("%2e%2e", url_ok("/x/%2E%2e/users/@me"), false);
    check("a fragment", url_ok("/x#frag"), false);
    check("a backslash", url_ok("/x\\y"), false);
    check("a NUL", url_ok(std::string("/x\0y", 4)), false);
    check("a space", url_ok("/x y"), false);
    check("over 4 KiB", url_ok("/" + std::string(4100, 'a')), false);
    check("RestAPI path with a query (api_path_ok)", api_path_ok("/channels/1/messages?around=2&limit=1"), true);
    // api_path_ok (core/rest.cpp's RestAPI paths): percent-encoded dots, slashes and backslashes
    // before the query, which a server may decode into a ".." segment
    check("api_path_ok: ..", api_path_ok("/channels/1/../../users/@me"), false);
    check("api_path_ok: %2e%2e", api_path_ok("/channels/1/%2e%2e/users/@me"), false);
    check("api_path_ok: %2E%2E", api_path_ok("/channels/1/%2E%2E/users/@me"), false);
    check("api_path_ok: .%2e", api_path_ok("/channels/1/.%2e/users/@me"), false);
    check("api_path_ok: %2e.", api_path_ok("/channels/1/%2e./users/@me"), false);
    check("api_path_ok: %2f", api_path_ok("/channels/1%2f..%2fusers"), false);
    check("api_path_ok: %2F", api_path_ok("/channels/1%2Fx"), false);
    check("api_path_ok: %5c", api_path_ok("/channels/1%5c..%5cusers"), false);
    check("api_path_ok: %5C", api_path_ok("/channels/1%5Cx"), false);
    check("api_path_ok: an encoded emoji reaction", api_path_ok("/channels/1/messages/2/reactions/%F0%9F%91%8D/@me"), true);
    check("api_path_ok: a custom emoji (name%3Aid)", api_path_ok("/channels/1/messages/2/reactions/cat%3A123/@me"), true);
    check("api_path_ok: %2f in the query is fine", api_path_ok("/channels/1/messages?url=https%3A%2F%2Fx.test%2Fa"), true);
    check("api_path_ok: %2e in the query is fine", api_path_ok("/guilds/1/messages/search?content=a%2e%2eb"), true);
    check("url_ok: %2f in the path", url_ok("/x/%2F/users/@me"), false);
    check("url_ok: %5c in the path", url_ok("/x/%5c/users/@me"), false);
    // queries
    check("a query", parsed("/x?content=hello+world&slop=3"), true);
    check(".. in a query value is fine", parsed("/x?content=wait..."), true);
    check("32 pairs", parsed([] { std::string u = "/x?"; for (int i = 0; i < 32; i++) u += (i ? "&k" : "k") + std::to_string(i) + "=1"; return u; }()), true);
    check("33 pairs", parsed([] { std::string u = "/x?"; for (int i = 0; i < 33; i++) u += (i ? "&k" : "k") + std::to_string(i) + "=1"; return u; }()), false);
    check("an uppercase key", parsed("/x?Content=x"), false);
    check("a key over 64 bytes", parsed("/x?" + std::string(65, 'k') + "=1"), false);
    check("a 64-byte key", parsed("/x?" + std::string(64, 'k') + "=1"), true);
    check("a bad escape", parsed("/x?q=%zz"), false);
    check("a cut escape", parsed("/x?q=%4"), false);
    check("a control character", parsed("/x?q=%0A"), false);
    check("DEL", parsed("/x?q=%7F"), false);
    check("invalid UTF-8", parsed("/x?q=%FF"), false);
    check("an overlong encoding", parsed("/x?q=%C0%AF"), false);
    check("an encoded surrogate", parsed("/x?q=%ED%A0%80"), false);
    check("a cut sequence", parsed("/x?q=%C3"), false);
    check("non-ASCII", parsed("/x?q=h%C3%A9llo%F0%9F%98%80"), true);
    check("a 2 KiB value", parsed("/x?q=" + std::string(2048, 'a')), true);
    check("a value over 2 KiB", parsed("/x?q=" + std::string(2049, 'a')), false);
    check("an empty value, a key without =, empty parts", parsed("/x?q=&flag&&a=1"), true);
    check("an empty key", parsed("/x?=1"), false);
    Pairs p;
    bool ok = parse_query("?content=a+b%20c&slop=3&flag", &p);
    check("decoded pairs", ok && p.size() == 3 && p[0] == Pairs::value_type{"content", "a b c"} && p[1].second == "3" && p[2] == Pairs::value_type{"flag", ""}, true);
    check("no query: no pairs", parse_query("", &p) && p.empty(), true);
    // query_value / query_limit: what core/http.cpp reads from Phoenix's query to undo a raised limit
    // (and whether the page was after a message: then its oldest items are kept).
    auto value = [](const std::string& q, const char* k) { std::string v; return query_value(q, k, &v) ? v : std::string("<none>"); };
    check("query_value: a key", value("?limit=50&after=5", "after") == "5", true);
    check("query_value: the first key", value("?limit=50&after=5", "limit") == "50", true);
    check("query_value: no such key", value("?limit=50&before=5", "after") == "<none>", true);
    check("query_value: a longer key isn't it", value("?afterx=1", "after") == "<none>", true);
    check("query_value: a key without =", value("?after&limit=2", "after") == "<none>", true);
    check("query_value: an empty value", value("?after=&limit=2", "after").empty(), true);
    check("query_value: an empty query", value("", "after") == "<none>", true);
    check("query_value: no leading ?", value("a=1&b=2", "b") == "2", true);
    check("query_limit: 50", query_limit("?limit=50&before=1") == 50, true);
    check("query_limit: none", query_limit("?before=1") == 0, true);
    check("query_limit: not a number", query_limit("?limit=5x") == 0, true);
    check("query_limit: too long", query_limit("?limit=1234567") == 0, true);
    // header_ok: fetch's request headers (core/js.cpp n_fetch refuses the request when one fails)
    check("header_ok: a header", header_ok("Authorization", "DeepL-Auth-Key abc:fx"), true);
    check("header_ok: an empty value", header_ok("X-Empty", ""), true);
    check("header_ok: token characters in the name", header_ok("x-a.b_c~d!#$%&'*+^`|", "1"), true);
    check("header_ok: CR LF in the value", header_ok("Cookie", "a=1\r\nX-Injected: 1"), false);
    check("header_ok: LF in the value", header_ok("Cookie", "a=1\nX-Injected: 1"), false);
    check("header_ok: CR in the value", header_ok("Cookie", "a=1\r"), false);
    check("header_ok: NUL in the value", header_ok("Cookie", std::string("a\0b", 3)), false);
    check("header_ok: CR LF in the name", header_ok("X-A\r\nX-B", "1"), false);
    check("header_ok: LF in the name", header_ok("X-A\nX-B", "1"), false);
    check("header_ok: a colon in the name", header_ok("X-A: b", "1"), false);
    check("header_ok: a space in the name", header_ok("X A", "1"), false);
    check("header_ok: NUL in the name", header_ok(std::string("X\0A", 3), "1"), false);
    check("header_ok: an empty name", header_ok("", "1"), false);
    printf("\n%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
