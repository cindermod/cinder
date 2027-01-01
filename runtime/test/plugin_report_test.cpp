// core/plugin_report.h: the reader's answer into a Report, and who reads which plugin when. The reader itself: translate_test.cpp
// (in Cinder's engine) and plugin_report_test.mjs. sh test/plugin_report_test.sh (from runtime).
#include "core/plugin_report.h"
#include "core/report_words.h"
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

// All that is on the screen, a line each.
static std::string screen(const Words& w) {
    std::string s = w.headline;
    for (const std::string& l : w.reasons) s += "\n- " + l;
    if (!w.more.empty()) s += "\n" + w.more;
    for (const std::string& l : w.after) s += "\n" + l;
    return s;
}
static void says(const char* what, const Report& r, const std::string& want) { const std::string got = screen(words(r)); check(what, got == want, got); }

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

    reports.put("a\n4", Report{"some", {}, {}, {}});
    check("one that the window about a download made is there at once", reports.get("a\n4", ask) && reports.get("a\n4", ask)->verdict == "some" && !ask);
    check("the host is known now: all are made anew", reports.again() && !reports.get("a\n4", ask) && ask && reports.again() && !reports.again());
    {
        Reports turn;
        turn.get("x", ask);
        turn.add("x", Plugin{"1", "", "", {}, {}});
        int reads = 0;
        turn.work([&](const Plugin&) { reads++; turn.again(); return Report{}; }, [] {});
        check("... also one that is being read then", reads == 1 && !turn.get("x", ask) && ask);
        turn.add("x", Plugin{"1", "", "", {}, {}});
        turn.again();
        turn.work([&](const Plugin&) { reads++; return Report{}; }, [] {});
        check("... and none that waits is read for nothing", reads == 1);
    }

    // ---- the words
    check("before the report is there", screen(words(std::nullopt)) == "Cinder is reading its files. That can take a few seconds.");
    const std::map<std::string, std::string> cinders = {{"text.messageHeader", "text and icons after the time of a message"}, {"menu.user", "entries in the menu of a user"}, {"commands", "run plugin slash commands when you submit them"}};
    says("some: it may do nothing, and what it has", {"some", {{"patches", {}, 3, false}, {"event", {"VOICE_X", "RTC_Y"}, 4, false}}, {"menu.user", "commands", "settings"}, cinders},
         "Some of what it needs isn't here. It may do little or nothing.\n- It changes Discord's web app in 3 places. The new app has none, so that does nothing.\n"
         "- Events that don't come here: \u201cVOICE_X\u201d, \u201cRTC_Y\u201d and 4 more.\nCinder has what it needs for: entries in the menu of a user; slash commands; its settings.");
    says("patches, and nothing but menus beside them", {"some", {{"patches", {}, 1, false}}, {"menu.user", "settings"}, cinders},
         "Some of what it needs isn't here. It may do little or nothing.\n- It changes Discord's web app. The new app has none, so that does nothing.\nCinder has what it needs for: entries in the menu of a user; its settings.\n"
         "Its menu entries can appear, but what they switch may be a change to the web app.");
    says("clear is no promise", {"clear", {{"style", {}, 0, false}}, {"commands"}, cinders}, "Cinder found nothing that's missing.\n- It has styles for a web page. They do nothing here.\nWhether it does what it says, you'll see when it's on.");
    says("nothing", {"nothing", {{"patches", {}, 2, false}}, {"settings"}, {}}, "It most likely does nothing here.\n- It changes Discord's web app in 2 places. The new app has none, so that does nothing.");
    says("nothing, and no reason", {"nothing", {}, {}, {}}, "It most likely does nothing here.\nCinder found nothing in it that starts something here.");
    says("stops", {"stops", {{"library", {"openpgp"}, 0, true}}, {"commands"}, cinders}, "It can't start here.\n- Libraries that aren't in its files. Only the person who made the plugin can add them: \u201copenpgp\u201d.");
    says("unread", {"unread", {{"none", {}, 0, false}}, {}, {}}, "Cinder couldn't read all of it, so it can't tell.\n- There is no Vencord plugin in this file.");
    const Report lacks{"some", {{"feature", {"text.messageHeader", "commands", "hook.Odd"}, 1, false}, {"patches", {}, 1, false}}, {}, cinders};
    says("what this system can't do, in Cinder's words, and an id without words is only counted", lacks, "Some of what it needs isn't here. It may do little or nothing.\n"
         "- Cinder can't do this on your computer right now: text and icons after the time of a message; slash commands and 2 more.\n- It changes Discord's web app. The new app has none, so that does nothing.");
    Report full{"stops", {}, {}, {}};
    for (const char* kind : kKinds) full.lines.push_back({kind, {}, 0, false});
    Words w = words(full);
    check("at most six, and how many more", w.reasons.size() == kReasons && w.more == "and 14 more" && w.after.empty(), w.more);
    for (const char* kind : kKinds) {
        const std::string one = reason(full, {kind, {}, 0, false}), named = reason(full, {kind, {"a.b"}, 2, false});
        check("every kind has a sentence", one.size() > 15 && one.back() == '.' && named.back() == '.', kind);
        check("... none of them promises something", named.find("works") == std::string::npos && named.find("safe") == std::string::npos && named.find("checked") == std::string::npos, named);
        // What a name says can't be taken for Cinder's words: it is in quotes, behind them, and there is no more than one line.
        if (const size_t at = named.find("a.b"); at != std::string::npos) check("... a name is in quotes behind Cinder's words", at > 20 && named.substr(at - 3, 9) == "\u201ca.b\u201d", named);
        check("... on one line", named.find('\n') == std::string::npos);
    }
    check("the longest names still are a few lines", reason(full, {"module", std::vector<std::string>(kNames, std::string(kLongest, 'x')), kMore, true}).size() < 420);
    w = words(lacks);
    const std::string note = std::string("This replaces Cinder's own plugin. ") + kPatchNote + "\nNot available on Linux yet: text and icons after the time of a message\nNot available on Linux yet: something else\nDoesn't work with this version of Discord: run plugin slash commands when you submit them";
    check("the page doesn't say the same twice", rest_of(note, w) == std::vector<std::string>{"This replaces Cinder's own plugin.", "Not available on Linux yet: something else"});
    check("... and without a report says all of it", rest_of(note, words(std::nullopt)).size() == 4 && rest_of("", w).empty());
    auto line = [](const char* verdict, const char* part = "") { return card_line(Report{verdict, {}, {}, {}}, part); };
    check("the line on its card", line("clear").empty() && line("unread").empty() && line("stops").rfind("Can't start here", 0) == 0 &&
          line("nothing").rfind("Most likely does nothing", 0) == 0 && line("some").rfind("Some of what it needs", 0) == 0);
    const char* const in_part = "Works in part on Linux so far: see its page";
    check("... instead of one that says it works", line("some", in_part) == line("some") && line("nothing", in_part) == line("nothing") && line("clear", in_part) == line("some") &&
          card_line(std::nullopt, in_part) == line("some") && card_line(std::nullopt).empty());
    check("... but not of why it is off", line("stops", "Can't start") == "Can't start" && line("clear", "Switched off by Cinder") == "Switched off by Cinder");

    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
