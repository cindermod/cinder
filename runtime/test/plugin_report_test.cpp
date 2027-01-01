// core/plugin_report.h: the reader's answer into a Report, and who reads which plugin when. The reader itself: translate_test.cpp
// (in Cinder's engine) and plugin_report_test.mjs. sh test/plugin_report_test.sh (from runtime).
#include "core/plugin_report.h"
#include <cstdio>
#include <functional>
#include <thread>

using namespace plugin_report;
static int bad = 0, all = 0;
static void check(const char* what, bool pass, const std::string& got = "") {
    all++;
    if (!pass) { bad++; printf("FAIL %s%s%s\n", what, got.empty() ? "" : ": ", got.c_str()); }
}
static std::string flat(const Report& r) {
    std::string s = r.verdict;
    for (const Line& l : r.lines) {
        s += std::string(" ") + (l.stops ? "!" : "") + l.kind + "(";
        for (const std::string& n : l.names) s += n + ",";
        s += std::to_string(l.more) + ")";
    }
    for (const std::string& f : r.found) s += " +" + f;
    for (const auto& [id, w] : r.words) s += " " + id + "=" + w;
    return s;
}
static void is(const char* what, const std::string& text, const std::string& want) { const std::string got = flat(parse(text)); check(what, got == want, got); }

struct Answer { bool ok; std::string code; };
struct Fake {   // a translate::Translator
    std::vector<std::string> asked;
    std::string plugin;
    int slow_ms = 0;
    Answer file(const std::string& source, const std::string&) {
        std::this_thread::sleep_for(std::chrono::milliseconds(slow_ms));
        return {source != "mistake", source};
    }
    Answer needs(const std::string& code) {
        asked.push_back(code);
        if (code == "big") return {true, std::string(kNeedsBytes + 1, ' ')};
        return {code != "unreadable", "{\"of\":\"" + code + "\"}"};
    }
    Answer report(const std::string& p) { plugin = p; return {true, "{\"format\":1,\"verdict\":\"clear\"}"}; }
};
struct User {   // a userplugins::Plugin
    std::string key, entry, native;
    std::map<std::string, std::string> files;
};

int main() {
    is("a whole one", R"({"format":1,"verdict":"stops","lines":[{"kind":"module","names":["@api/A"],"more":2,"stops":true},{"kind":"patches","names":[],"more":3,"stops":false}],"found":["settings"],"words":{"toast":"a small message"}})",
       "stops !module(@api/A,2) patches(3) +settings toast=a small message");
    for (const char* s : {"", "[]", "1", "{", "{\"format\":2,\"verdict\":\"clear\"}", "{\"format\":1}", "{\"format\":1,\"verdict\":\"fine\"}", "{\"format\":\"1\",\"verdict\":\"clear\"}"})
        is("no answer is no report", s, "unread");
    is("deep lists", "{\"format\":1,\"verdict\":\"clear\",\"lines\":" + std::string(100000, '[') + std::string(100000, ']') + "}", "unread");
    is("a kind of its own, and one twice", R"({"format":1,"verdict":"some","lines":[{"kind":"allow","names":["a"]},{"kind":"event","names":["A"]},{"kind":"event","names":["B"]},7]})", "some event(A,0)");
    is("names that are none", R"({"format":1,"verdict":"some","lines":[{"kind":"event","names":["Click Allow","a\nb","<b>","\u202e","\u0430","",7,"it's","a:b",")" + std::string(kLongest + 1, 'x') + R"(","OK_1"],"more":-5}]})", "some event(OK_1,0)");
    is("too many names, and others", R"({"format":1,"verdict":"some","lines":[{"kind":"event","names":["1","2","3","4","5","6","7","8"],"more":99999999999}]})", "some event(1,2,3,4,5,6,9999)");
    is("other types", R"({"format":1,"verdict":"some","lines":{"kind":"event"},"found":"a","words":["a"]})", "some");
    is("... inside", R"({"format":1,"verdict":"some","lines":[{"kind":"event","names":"a","more":"1","stops":"yes"}],"found":[1,"a b","toast"],"words":{"a b":"c","toast":1}})", "some event(0) +toast");
    {
        std::string s = R"({"format":1,"verdict":"clear","found":[)";
        for (int i = 0; i < 500; i++) s += (i ? ",\"f" : "\"f") + std::to_string(i) + "\"";
        check("not more found than there can be", parse(s + "]}").found.size() == kFound);
    }

    // ---- a plugin's files
    const User folder{"made/index.tsx", "/u/made/index.tsx", "/u/made/native.ts", {{"/u/made/index.tsx", "a"}, {"/u/made/native.ts", "b"}}};
    Plugin p = take(folder);
    check("a plugin in a folder", p.own == "/u/made" && p.entry == folder.entry && p.native == folder.native && p.files == folder.files && p.left_out.empty(), p.own);
    check("a single file has none", take(User{"made.tsx", "/u/made.tsx", "", {}}).own.empty() && take(User{"index.tsx", "/u/index.tsx", "", {}}).own.empty());
    check("one that was changed while Discord runs", take(User{"made/index.js", "/u\x01" "3/made/index.js", "", {}}).own == "/u\x01" "3/made");
    p = take(User{"a.js", "/u/a.js", "", {{"/u/a.js", "a"}, {"/u/b.js", std::string(kPluginBytes, 'b')}, {"/u/c.js", "c"}}});
    check("not more of it than is read", p.files.size() == 2 && p.left_out == std::vector<std::string>{"/u/b.js"});
    p = take(User{"made/index.tsx", "/u/made/index.tsx", "", {{"/u/made/a.txt?text", std::string(kPluginBytes, 'b')}, {"/u/made/index.tsx", "a"}}});
    check("its texts take no room", p.left_out.empty() && p.files == std::map<std::string, std::string>{{"/u/made/a.txt?text", ""}, {"/u/made/index.tsx", "a"}});
    {
        Fake t;
        const Report r = read(t, Plugin{"/u/a.js", "", "", {{"/u/b.txt?text", "mistake"}}, {}}, "");
        check("a text is never read as code", t.asked == std::vector<std::string>{"export default \"\";"}, t.asked.empty() ? "nothing asked" : t.asked[0]);
    }
    {
        Fake t;
        p = Plugin{"/u/a.js", "", "", {{"/u/a.js", "a"}, {"/u/b.js", "mistake"}, {"/u/c.js", "unreadable"}, {"/u/d.js", "big"}}, {"/u/\"e.js"}};
        const Report r = read(t, p, "{\"platform\":\"linux\"}");
        check("the reader's answer", r.verdict == "clear");
        check("what it is asked", t.plugin == R"({"entry":"/u/a.js","native":"","own":"","host":{"platform":"linux"},"files":{"/u/\"e.js":null,"/u/a.js":{"of":"a"},"/u/b.js":null,"/u/c.js":null,"/u/d.js":null}})", t.plugin);
        check("a path that is no text", (p.files = {{"/u/\xff.js", "a"}}, p.left_out.clear(), read(t, p, "").verdict == "clear") && nlohmann::json::accept(t.plugin), t.plugin);
        Fake slow;
        slow.slow_ms = 30;
        p.files.clear();
        for (int i = 0; i < 10; i++) p.files["/u/" + std::to_string(i) + ".js"] = "a";
        read(slow, p, "", 50);
        check("no longer than its time", slow.asked.size() < 5 && nlohmann::json::parse(slow.plugin)["files"].size() == 10, std::to_string(slow.asked.size()));
    }

    // ---- who asks, and who reads
    Reports reports;
    bool ask = false;
    check("nothing yet, and the first one asks", !reports.get("a\n1", ask) && ask);
    check("... only the first", !reports.get("a\n1", ask) && !ask);
    check("other files are another one", !reports.get("a\n2", ask) && ask);
    check("a thread for the first", reports.add("a\n1", Plugin{"1", "", "", {}, {}}));
    check("... which reads the second too", !reports.add("a\n2", Plugin{"2", "", "", {}, {}}));
    int done = 0;
    std::string order;
    auto reading = [&](const Plugin& one) {
        order += one.entry;
        if (one.entry == "2") throw std::bad_alloc();
        if (one.entry == "1") check("one that comes while it reads needs no thread", !reports.add("a\n3", Plugin{"3", "", "", {}, {}}));
        Report r;
        r.verdict = "clear";
        return r;
    };
    reports.work(reading, [&] { done++; });
    check("each has its turn", order == "123" && done == 3, order);
    check("the answer", reports.get("a\n1", ask) && reports.get("a\n1", ask)->verdict == "clear" && !ask);
    check("one that couldn't be read is unread, not waiting", reports.get("a\n2", ask) && reports.get("a\n2", ask)->verdict == "unread");
    check("then a new thread", reports.add("a\n1", Plugin{"1", "", "", {}, {}}));
    reports.forget("a\n1");
    check("forgotten, it can be asked for again", !reports.get("a\n1", ask) && ask);

    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
