// core/user_plugins.h: which files a user plugin is made of, and when it may run.
// sh test/user_plugins_test.sh, on Windows test\user_plugins_test.cmd (from runtime).
#include "core/user_plugins.h"
#include "core/user_questions.h"
#include "core/own_instead.h"
#include "core/plugin_start_notes.h"
#include "core/plugin_notes.h"
#include <cstdarg>
#include <cstdio>
#include <list>
#include <set>

using namespace userplugins;
using nlohmann::json;
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char b[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    g_log.push_back(b);
}
static int bad = 0, all = 0;
static void check(const char* what, bool pass, const std::string& got = "") {
    all++;
    if (!pass) { bad++; printf("FAIL %s%s%s\n", what, got.empty() ? "" : ": ", got.c_str()); }
}

// The page draws the questions, before any report is there.
static std::vector<Shown> draw(Questions& q, int64_t at) { return q.drawn(at, [](const std::string&, const std::string&) { return plugin_report::Words{}; }); }

int main() {
    {
        // Only simulate the notes and the UI decision. Nothing is launched.
        PluginStartNotes notes;
        check("no recent plugin start", notes.try_relaunch().owns_lock());
        notes.script(true);
        check("during a script's first 30 seconds", !notes.try_relaunch());
        notes.native(true);
        check("overlapping script and C++ crash detection", !notes.try_relaunch());
        notes.script(false);
        check("the native minute is still running", !notes.try_relaunch());
        notes.native(false);
        {
            auto attempt = notes.try_relaunch();
            check("both startup notes have been cleared", attempt.owns_lock());
        }
        check("a returned attempt does not prevent a retry", notes.try_relaunch().owns_lock());
        notes.native(true);
        notes.script(true);
        notes.native(false);
        check("a later live edit has its own startup window", !notes.try_relaunch());
        notes.script(false);
        check("relaunch needs a new request after the last note", notes.try_relaunch().owns_lock());
    }
    check("sha256: empty", sha256("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    check("sha256: abc", sha256("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    check("sha256: two blocks", sha256("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ==
          "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    check("sha256: a million a", sha256(std::string(1000000, 'a')) == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");

    check("collapse", collapse("C:/u/a/../b/./c.js") == "C:/u/b/c.js" && collapse("/home/x/./y.js") == "/home/x/y.js");
    check("relative names", relative_names("import a from './a'; import(\"../b.js\"); `./c`; '.d'; './cut\n'; \"x/./y\"") ==
          (std::vector<std::string>{"./a", "../b.js", "./c"}));

    std::map<std::string, std::string> disk{
        {"/p/one.js", "import './lib/a'; import x from \"./gone\";"}, {"/p/lib/a.js", "import '../one'; import './b.js'"}, {"/p/lib/b.js", "b"},
        {"/p/lib/unused.js", "u"}, {"/p/two/index.js", "import '../lib/b'"}, {"/p/two/readme.js", "never imported"}};
    int reads = 0;
    Reader read = [&](const std::string& p, std::string& out) {
        reads++;
        auto it = disk.find(p);
        if (it == disk.end()) return false;
        out = it->second;
        return true;
    };
    Plugin one = collect("/p", "one.js", read);
    check("a file and all it imports", one.files.size() == 3 && one.files.count("/p/lib/b.js") && one.entry == "/p/one.js");
    check("a circle of imports ends, and nothing is read twice", reads == 3 + 6 + 8);   // each missing name before a .js, and all of "./gone"
    check("a folder's index.js", collect("/p", "two/index.js", read).files.size() == 2);
    {   // its native.ts, which nothing imports
        std::map<std::string, std::string> disk{{"/p/pet/index.tsx", "1"}, {"/p/pet/native.ts", "import \"./more\";"}, {"/p/pet/more.ts", "2"}, {"/p/one.js", "1"}, {"/p/native.ts", "3"}};
        const Reader files = [&](const std::string& p, std::string& out) { auto it = disk.find(p); if (it == disk.end()) return false; out = it->second; return true; };
        const Plugin pet = collect("/p", "pet/index.tsx", files);
        check("a folder's native.ts belongs to it", pet.native == "/p/pet/native.ts" && pet.files.size() == 3);
        check("... also after a change", moved(pet, "/p", 2).native == "/p\x01" "2/pet/native.ts");
        disk["/p/pet/native.ts"] = "4";
        check("... which is asked about", collect("/p", "pet/index.tsx", files).hash != pet.hash);
        check("a single file has none", collect("/p", "one.js", files).native.empty() && collect("/p", "one.js", files).files.size() == 1);
        disk["/p/other/index.ts"] = "import './native';";
        disk["/p/other/native/index.ts"] = "export const x = 1;";
        const Plugin other = collect("/p", "other/index.ts", files);
        check("a nested native module is a normal import", other.native.empty() && other.files.count("/p/other/native/index.ts"));
        disk["/p/other/index.ts"] = "export const y = 2;";
        check("an unused native folder stays out of the plugin", collect("/p", "other/index.ts", files).files.size() == 1);
        check("what Node could do: said", library_missing("/p/pet", "child_process") == "This plugin wants to start programs. Cinder doesn't allow that." && library_missing("", "node:fs/promises").find("any file") != std::string::npos && library_missing("/p/pet", "gifenc").find("gifenc.js") != std::string::npos);
    }
    disk["/p/lib/unused.js"] = "changed";
    check("a file it doesn't import doesn't matter", collect("/p", "one.js", read).hash == one.hash);
    disk["/p/lib/b.js"] = "b2";
    Plugin changed = collect("/p", "one.js", read);
    check("an imported file changed", changed.hash != one.hash && !changed.hash.empty());
    disk["/p/gone.js"] = "now there";
    check("a missing import turned up", collect("/p", "one.js", read).hash != changed.hash);
    disk.erase("/p/gone.js");
    disk["/q/one.js"] = disk["/p/one.js"]; disk["/q/lib/a.js"] = disk["/p/lib/a.js"]; disk["/q/lib/b.js"] = disk["/p/lib/b.js"];
    check("the folder moved: still the same plugin", collect("/q", "one.js", read).hash == changed.hash);
    check("no such file", collect("/p", "none.js", read).hash.empty() && collect("/p", "none.js", read).files.empty());
    disk["/p/big.js"] = std::string(kMaxBytes + 1, 'x');
    check("too big: no hash, so never allowed by it", collect("/p", "big.js", read).hash.empty());

    {
        // The same files as the build finds (tools/build_plugins.mjs): TypeScript, JSX, and folders with an index file.
        std::map<std::string, std::string> d{
            {"/u/w/index.tsx", "import './utils'; import './ui/Button.js'; import './lib'; import './types.d'; import './style'; import './data.json';"},
            {"/u/w/utils.ts", "import '../shared'"}, {"/u/w/ui/Button.tsx", ""}, {"/u/w/lib/index.jsx", ""}, {"/u/w/style.js", ""}, {"/u/w/style.tsx", ""},
            {"/u/w/types.d.ts", ""}, {"/u/w/data.json", "{}"}, {"/u/shared.js", ""}, {"/u/w/native.cpp", ""}, {"/u/w/other.ts", ""}};
        const Reader from_d = [&](const std::string& p, std::string& out) { auto it = d.find(p); if (it == d.end()) return false; out = it->second; return true; };
        const Plugin w = collect("/u", "w/index.tsx", from_d);
        std::string got;
        for (const auto& [p, src] : w.files) got += p.substr(3) + " ";
        check("TypeScript, JSX and index files are found", got == "shared.js w/index.tsx w/lib/index.jsx w/style.tsx w/types.d.ts w/ui/Button.tsx w/utils.ts ");
        d["/u/w/index.tsx"] += "import {a} from 'gif'; import \"deep/lib\"; await import( 'late' ); import 'none'; const from = 'word'; x.from \"no\"; import '../w/../../out'; import '.'; import '..'; import './sub/'; import b from \"@utils/types\";";
        for (const char* f : {"gif.js", "deep/lib/index.js", "late.ts", "word.js", "no.js", "sub/index.ts", "sub/deep/index.ts"}) d[std::string("/u/w/") + f] = "";
        d["/u/gif.js"] = d["/out.js"] = "";
        auto lib = [&](const char* key) {
            std::string out;
            const Plugin with = collect("/u", key, from_d);
            for (const auto& [p, src] : with.files)
                for (const char* f : {"/gif.js", "/deep/lib/index.js", "/late.ts", "/word.js", "/no.js"}) if (p.size() > strlen(f) && p.compare(p.size() - strlen(f), std::string::npos, f) == 0) out += p + " ";
            return out;
        };
        d["/u/w/sub/deep/index.ts"] = "import '..'";
        const Plugin dots = collect("/u", "w/sub/deep/index.ts", from_d);
        check("'..' is the index file of the folder above", dots.files.size() == 2 && dots.files.count("/u/w/sub/index.ts"));
        check("... as '.' is of its own, never a file beside the folder", neighbour("/u/w/", ".") == "/u/w/index" && neighbour("/u/w/", "..") == "/u/index" && neighbour("/u/w/", "./sub/") == "/u/w/sub/index" && neighbour("/u/w/", "./x.y") == "/u/w/x.y" && !relative(".x") && !relative("@a/b"));
        check("a library is a file in the plugin's folder", lib("w/index.tsx") == "/u/w/deep/lib/index.js /u/w/gif.js /u/w/late.ts ");
        d["/u/one.ts"] = "import 'gif'";
        check("... and a plugin without a folder has none", lib("one.ts").empty() && library_missing("", "gif").find("Make a folder") != std::string::npos);
        for (const char* i : {"index.tsx", "index.ts", "index.jsx", "index.js"}) {
            d[std::string("/u/") + i] = "import 'gif'; import 'w'";
            check("... nor has an index file directly in the folder: others' files are no library of its", collect("/u", i, from_d).files.size() == 1);
            d.erase(std::string("/u/") + i);
        }
        check("... nor is anything outside of it one", library("/u/w", "x/../../gif", [](const std::string&) { return true; }).empty() && library("/u/w", "../gif", [](const std::string&) { return true; }).empty());
        check("style sheets", style_sheet("./styles.css") && style_sheet("../a/b.css?managed") && style_sheet("x.css"));
        check("no style sheets", !style_sheet("./style.css.ts") && !style_sheet("./css") && !style_sheet(".css") && !style_sheet("./a.scss") && !style_sheet("./a?b.css") && !style_sheet(""));
        d["/u/w/index.tsx"] = "import './utils'";
        const std::string before = collect("/u", "w/index.tsx", from_d).hash;
        d["/u/w/utils.ts"] += " ";
        check("a change in any of them is a new question", collect("/u", "w/index.tsx", from_d).hash != before);
        check("which files are plugins", plugin_file("a.tsx") && plugin_file("a.ts") && plugin_file("a.jsx") && plugin_file("a.js") && !plugin_file("a.d.ts") && !plugin_file("a.json") && !plugin_file("a.cpp") && !plugin_file("a.dll") && !plugin_file(".ts"));
        auto only = [](std::string f) { return [f](const std::string& p) { return p == f; }; };
        check("a file with .js in its name that is TypeScript", resolve("/a/x.js", only("/a/x.ts")) == "/a/x.ts" && resolve("/a/x.jsx", only("/a/x.ts")).empty() && resolve("/a/x.web", only("/a/x.web.ts")) == "/a/x.web.ts");
    }

    std::set<std::string> enabled;
    auto on = [&](const std::string& n) { return enabled.count(n) > 0; };
    auto about = [](const char* n) { return nlohmann::json::array({{{"name", n}}}); };
    Record r;
    ran(r, one, about("One"));
    r = parse(dump(r));
    check("saved and read again", names_of(r.plugins["one.js"]) == std::vector<std::string>{"One"});
    check("allowed and off: not loaded", decide(r, one, on) == Load::Off);
    enabled = {"One"};
    check("allowed and on", decide(r, one, on) == Load::Run);
    check("changed and on: asked", decide(r, changed, on) == Load::Ask);
    enabled.clear();
    check("changed while off: asked when it is switched on", decide(r, changed, on) == Load::Waiting);
    Plugin two = collect("/p", "two/index.js", read);
    check("new: asked", decide(r, two, on) == Load::Ask);

    answer(r, two.key, two.hash, false);
    check("refused: not asked again", decide(r, two, on) == Load::Waiting);
    Plugin two2 = two;
    two2.hash = "other";
    check("refused, then changed: asked", decide(r, two2, on) == Load::Ask);
    answer(r, two.key, two.hash, true);
    check("allowed: runs", decide(r, two, on) == Load::Run && flag_of(r.plugins[two.key], "fresh"));
    check("the yes is for these files only", decide(r, two2, on) == Load::Ask);
    answer(r, one.key, changed.hash, true);
    check("a change allowed while off runs once, to be switched on", decide(r, changed, on) == Load::Run);
    ran(r, two, nlohmann::json::array());
    check("a plugin that defines nothing is tried again", decide(r, two, on) == Load::Run);
    forget_missing(r, {"one.js"});
    check("a file that is gone is forgotten", !r.plugins.contains(two.key) && r.plugins.contains("one.js") && decide(r, two, on) == Load::Ask);
    r = parse("{\"plugins\": {\"one.js\": 7, \"two/index.js\": {\"sha256\": 1, \"allowed\": \"yes\", \"about\": [3, {}]}}}");
    check("damaged entries allow nothing", decide(r, one, on) == Load::Ask && decide(r, two, on) == Load::Ask);
    Plugin big = one;
    big.hash.clear();
    r.plugins["one.js"] = {{"sha256", ""}, {"allowed", true}};
    check("no hash is never allowed", decide(r, big, on) == Load::Ask);
    r.plugins["one.js"] = {{"big", true}};
    check("too big: said once, then when it is switched on", decide(r, big, on) == Load::Waiting);

    // ---- entries of the record with something of another type: left out, so asked again, and nothing throws
    for (const char* wrong : {"7", "null", "[]", "{\"sha256\": 1}", "{\"allowed\": \"yes\"}", "{\"fresh\": 1}", "{\"turnOn\": []}", "{\"big\": \"\"}",
             "{\"about\": {}}", "{\"about\": [3]}", "{\"about\": [{}]}", "{\"about\": [{\"name\": \"\"}]}", "{\"about\": [{\"name\": 1}]}",
             "{\"about\": [{\"name\": \"A\", \"description\": 1}]}", "{\"about\": [{\"name\": \"A\", \"authors\": [1]}]}", "{\"about\": [{\"name\": \"A\", \"authorIds\": [1]}]}", "{\"about\": [{\"name\": \"A\", \"security\": [1]}]}", "{\"about\": [{\"name\": \"A\", \"privacy\": \"x\"}]}", "{\"about\": [{\"name\": \"A\", \"flux\": \"x\"}]}",
             "{\"about\": [{\"name\": \"A\", \"protects\": \"x\"}]}", "{\"about\": [{\"name\": \"A\", \"required\": 1}]}", "{\"about\": [{\"name\": \"A\", \"options\": [1]}]}",
             "{\"about\": [{\"name\": \"A\", \"options\": [{\"type\": \"3\"}]}]}", "{\"about\": [{\"name\": \"A\", \"options\": [{\"key\": 1}]}]}",
             "{\"about\": [{\"name\": \"A\", \"options\": [{\"type\": 4, \"options\": [{\"label\": 1}]}]}]}"}) {
        r = parse(std::string("{\"plugins\": {\"x.js\": {\"allowed\": true, \"sha256\": \"1\"}, \"one.js\": ") + wrong + "}}");
        if (r.plugins.contains("one.js") || !r.plugins.contains("x.js") || decide(r, one, on) != Load::Ask) { check(wrong, false); break; }
    }
    check("damaged entries are left out, the others stay", r.plugins.size() == 1);
    json whole = {{"name", "A"}, {"description", "d"}, {"authors", {"me"}}, {"authorIds", {"100000000000000001"}}, {"privacy", json::array()}, {"security", {"s"}}, {"protects", true}, {"menus", json::array()}, {"flux", {"X"}}, {"gateway", {"Y"}},
                  {"options", {{{"key", "k"}, {"type", 4}, {"description", ""}, {"default", nullptr}, {"options", {{{"label", "l"}, {"value", 1}}}}}}}};
    r = {};
    ran(r, one, json::array({whole}));
    check("what Cinder writes itself is read again", parse(dump(r)).plugins == r.plugins);

    // ---- whole sessions, one after the other, on a made-up disk
    struct Machine {
        std::map<std::string, std::string> files{{"/u/a.js", "definePlugin({ name: \"A\" })"}};
        std::set<std::string> cut, own;              // files that throw after what they define; Cinder's own plugins
        std::map<std::string, std::vector<std::string>> defines{{"a.js", {"A"}}, {"b.js", {"B"}}, {"two.js", {"T1", "T2"}}};
        std::string record;
        bool has_record = false, listed = true, ask = true, dead = false;
        std::vector<std::string> unseen;             // names that can't be looked at
        std::vector<Broken> away, cards;             // ... links to what isn't there; what has a card
        bool record_full = false, settings_full = false, settings_linked = false, safe = false;
        std::map<std::string, bool> disk, now;       // the switches: in settings.json, and in this session
        std::map<std::string, std::string> broken;   // Cinder's list: name -> why
        std::map<std::string, std::string> own_versions, may;   // Cinder's; what the file that ran last may replace
        std::vector<std::string> before;             // ... and whose place it takes
        std::string note;                            // user-plugins-running.json
        bool note_unreadable = false, first_unreadable = false;
        std::set<std::string> shut;                  // files that can't be read
        bool crashed = false;                        // ... which a normal quit takes away
        double clock = 100;
        std::vector<std::string> notes_at_run;       // the note, each time a file runs
        std::vector<std::string> log;                // what ran and what was written, in order
        int changed = 0, loaded = 0, failed = 0;
        Loader l;
        void start() {
            l = Loader();
            l.own = own; l.own_versions = own_versions;
            if (!std::exchange(crashed, false) && !safe) note.clear();
            now = disk; notes_at_run.clear(); log.clear(); loaded = failed = 0;
            l.host.run = [this](const Plugin& p, json& about, std::string& problem) {
                log.push_back("run " + p.key);
                notes_at_run.push_back(note);
                may = p.replaces;
                before = p.before;
                if (cut.count(p.key)) problem = "index.tsx, line 12: x is not defined";
                if (dead) return false;
                about = json::array();
                for (const std::string& n : defines[p.key]) about.push_back({{"name", n}, {"enabledByDefault", true}, {"off", "x"}, {"patches", n == "Web"}});
                return !cut.count(p.key);
            };
            l.host.loaded = [](const std::string&) {};
            l.host.blocked = [this](const std::string& n) { return safe || broken.count(n) > 0; };
            l.host.safe = safe;
            l.host.saved_on = [this](const std::string& n) { return now.count(n) && now[n]; };
            l.host.why = [this](const std::string& n) { return broken[n]; };
            l.host.on = [this](const std::string& n) { return !safe && !broken.count(n) && now.count(n) && now[n]; };
            l.host.has_switch = [this](const std::string& n) { return now.count(n) > 0; };
            l.host.set_switch = [this](const std::string& n, bool v) { if (settings_linked) return false; now[n] = v; return true; };   // (settings.cpp notices a full disk later)
            l.host.flush = [this] { if (settings_full) return false; if (!settings_linked) disk = now; log.push_back("settings"); return true; };
            l.host.drop = [this](const std::string& n) { now.erase(n); };
            l.host.write_record = [this](const std::string& s) { if (record_full) return false; record = s; has_record = true; log.push_back("record"); return true; };
            l.host.changed = [this] { changed++; };
            l.host.write_note = [this](const std::string& s) { note = s; return true; };
            l.host.now = [this] { return clock; };
            l.host.unload = [this](const std::vector<std::string>& names) { for (const std::string& n : names) log.push_back("unload " + n); };
            l.host.clock = [this] { return 1.8e9 + clock; };
            l.host.dev = [this] { return dev; };
            l.host.have = [this] { asked_have++; return have; };
            const Disk d = look();
            l.load(d, loaded, failed);
        }
        bool dev = false;
        std::string have;                            // tools/plugin-report/have.json
        int asked_have = 0;
        Disk look() {
            Disk d;
            d.folder = "/u"; d.listed = listed; d.record_exists = has_record; d.record = record; d.note = note; d.note_unreadable = note_unreadable; d.ask = ask; d.unseen = unseen; d.away = away; d.broken = cards;
            for (const auto& [p, src] : files) d.keys.push_back(p.substr(3));
            d.read = [this](const std::string& p, std::string& out) { if (first_unreadable && p == "/u/a.js") return false; if (shut.count(p)) return false; auto it = files.find(p); if (it == files.end()) return false; out = it->second; return true; };
            return d;
        }
        // The files are other ones, while Discord runs.
        bool change(std::map<std::string, std::string> to) { files = std::move(to); log.clear(); const Disk d = look(); return l.refresh(begin(d, l.host.on), d); }
        std::string logged() const { std::string s; for (const std::string& x : log) if (x != "record" && x != "settings") s += (s.empty() ? "" : ", ") + x; return s; }
        void crash() { end(); crashed = true; }
        void left(const char* text) { end(); note = text; crashed = true; }
        void end() { if (!settings_full && !settings_linked) disk = now; }   // Discord is closed
        void flip(const std::string& n, bool v) { now[n] = v; l.sync(n); }
        bool ran(const char* key) const { return std::find(log.begin(), log.end(), std::string("run ") + key) != log.end(); }
        bool asks(const char* key) const { for (const json& q : l.questions()) if (q["key"] == key && !q.contains("ours")) return true; return false; }
        bool say(const char* key, bool yes) { for (const json& q : l.questions()) if (q["key"] == key) return l.answer(key, q["sha256"], yes); return false; }
        std::string problem(const char* key) const { for (const json& q : l.questions()) if (q["key"] == key) return q["problem"]; return ""; }
        json stub(const char* n) const { for (const json& s : l.stubs) if (s["name"] == n) return s; return nullptr; }
    };

    {
        Machine t;
        const std::string says = "Cinder can't read this file. Check its permissions.";
        t.files["/u/dir/index.tsx"] = "x";
        t.shut = {"/u/a.js", "/u/dir/index.tsx"};
        t.start();
        check("a file that can't be read: no question, its card says why", t.l.questions().empty() && t.failed == 2 && t.stub("a.js").value("off", "") == says && t.stub("dir/index.tsx").value("off", "") == says);
        check("... and Remove takes the file, or the folder", t.l.item_of("a.js") == "a.js" && t.l.item_of("dir/index.tsx") == "dir");
        t.shut.clear();
        check("once it can be read, it is asked about", t.change(t.files) && t.asks("a.js") && t.asks("dir/index.tsx") && !t.stub("a.js").contains("off"));
        t.say("a.js", true); t.l.step(); t.flip("A", true); t.end(); t.shut = {"/u/a.js"}; t.start();
        check("one that was allowed: still allowed when it can be read again", !t.ran("a.js") && t.stub("a.js").value("off", "") == says && (t.shut.clear(), t.change(t.files)) && !t.asks("a.js") && t.l.waits() && t.l.step().ok && t.ran("a.js"));
        t.shut = {"/u/a.js"};
        check("... and it stops while it can't be", t.change(t.files) && t.logged().find("unload A") != std::string::npos && t.stub("a.js").value("off", "") == says);
        check("... said once", !t.change(t.files));
        t.shut.clear(); t.change(t.files); t.l.step();
        auto other = t.files; other["/u/a.js"] += "// more";
        t.change(other); t.shut = {"/u/a.js"};
        check("... nor is a change asked about any more", t.asks("a.js") && t.change(other) && !t.asks("a.js") && t.stub("a.js").value("off", "") == says);
    }

    {
        Machine t;
        t.files = {{"/u/web.tsx", "w"}, {"/u/broken.tsx", "b"}, {"/u/fine.js", "f"}};
        t.defines = {{"web.tsx", {"Web"}}, {"fine.js", {"Fine"}}};
        t.cut = {"broken.tsx"};
        t.start();
        for (const char* k : {"web.tsx", "broken.tsx", "fine.js"}) t.say(k, true);
        t.end(); t.start();
        check("one that can't start: its page says where and why", t.ran("broken.tsx") && t.l.page_note("broken.tsx") == "broken.tsx can't start: index.tsx, line 12: x is not defined");
        t.l.host.dev = [] { return true; };
        check("in development mode with the lines around it, where there are any", t.l.page_note("broken.tsx") == "broken.tsx can't start: index.tsx, line 12: x is not defined");
        const Plugin p{"a/index.tsx", "/u/a/index.tsx", {{"/u/a/index.tsx", "one\r\ntwo\nthree\nfour\nfive"}, {"/u/a/ui/xindex.tsx", "no"}}, "", 1};
        check("... two on each side", lines_around(p, "index.tsx, line 3: x") == "\n   1  one\n   2  two\n> 3  three\n   4  four\n   5  five" &&
              lines_around(p, "index.tsx, line 5: x") == "\n   3  three\n   4  four\n> 5  five" && lines_around(p, "index.tsx, line 1: x").find("> 1  one") == 1);
        check("... and none where the place isn't known", lines_around(p, "x").empty() && lines_around(p, "other.ts, line 1: x").empty() && lines_around(p, "index.tsx, line 0: x").empty() && lines_around(p, "index.tsx, line 900: x").empty());
        check("one with patches for the web app: its page says so", t.l.page_note("Web").find("They do nothing") != std::string::npos);
        check("any other: nothing", t.l.page_note("Fine").empty() && t.l.page_note("None").empty());
        for (const char* n : {"Web", "broken.tsx"}) t.flip(n, false);
        t.end(); t.cut.clear(); t.start();
        check("... also while it is off, and an error is gone with the next start", !t.ran("web.tsx") && !t.l.page_note("Web").empty() && t.l.page_note("broken.tsx").empty());
    }

    {
        Machine recovery;
        recovery.files = {{"/u/a.js", "a"}, {"/u/b.js", "b"}};
        recovery.start();
        recovery.say("a.js", true); recovery.say("b.js", true);
        recovery.end(); recovery.start();
        const char* old = R"({"running":"a.js","recent":["a.js"]})";
        recovery.left(old);
        recovery.record_full = recovery.settings_full = true;
        recovery.start();
        check("failed crash recovery keeps its note and holds the next plugin", recovery.note == old &&
              !recovery.ran("a.js") && !recovery.ran("b.js") && recovery.l.host.safe);
        recovery.clock += 31; recovery.l.quiet();
        check("quiet cannot erase an unrecorded crash", recovery.note == old);
        recovery.crash();
        recovery.record_full = recovery.settings_full = false;
        recovery.note_unreadable = true; recovery.start();
        check("a locked note holds the other plugin", recovery.note == old && !recovery.ran("b.js") && recovery.l.host.safe);
        recovery.crash(); recovery.note_unreadable = false; recovery.listed = false; recovery.start();
        check("an incomplete listing cannot consume a crash note", recovery.note == old && recovery.l.host.safe);
        recovery.crash(); recovery.listed = true;
        const auto previous = recovery.record;
        recovery.record.clear(); recovery.start();
        check("unreadable approvals cannot consume a crash note", recovery.note == old && recovery.l.host.safe);
        recovery.crash(); recovery.record = previous; recovery.first_unreadable = true; recovery.start();
        check("a listed suspect can be temporarily unreadable", recovery.note == old && !recovery.ran("b.js") && recovery.l.host.safe);
        recovery.crash(); recovery.first_unreadable = false; recovery.start();
        check("after recovery only the other plugin runs", !recovery.ran("a.js") && recovery.ran("b.js") && !recovery.now["A"]);
    }
    {
        Machine t;
        t.files = {{"/u/one/index.ts", "a"}, {"/u/b.js", "b"}};
        t.defines["one/index.ts"] = {"A"};
        t.start(); t.say("one/index.ts", true); t.say("b.js", true);
        t.end(); t.start();
        const auto approvals = t.record;
        t.left(R"({"running":"one/index.ts"})");
        t.files.erase("/u/one/index.ts"); t.listed = false; t.start();
        check("inaccessible folder preserves its approval and crash note", !t.note.empty() && t.record == approvals && !t.ran("b.js"));
        t.crash(); t.files["/u/one/index.ts"] = "a"; t.listed = true; t.start();
        check("the recovered folder is held and the other plugin runs", !t.ran("one/index.ts") && t.ran("b.js") && !t.now["A"]);
    }
    {
        // A link whose disk isn't there now, or a folder without permission: what is known of it stays, and the others go on.
        Machine t;
        const std::map<std::string, std::string> all_there = {{"/u/one/index.ts", "a"}, {"/u/b.js", "b"}}, without = {{"/u/b.js", "b"}};
        t.files = all_there;
        t.defines["one/index.ts"] = {"A"};
        t.start(); t.say("one/index.ts", true); t.say("b.js", true);
        t.end(); t.start();
        const auto approvals = t.record;
        t.unseen = {"one"};
        check("its link leads nowhere while Discord runs: it goes on", !t.change(without) && t.logged().empty() && t.record == approvals);
        check("... and another one is noticed", t.change({{"/u/b.js", "b"}, {"/u/c.js", "c"}}) && t.asks("c.js") && t.logged().empty());
        t.files = without; t.end(); t.start();
        check("not there at a start: the others run, and its yes stays", t.ran("b.js") && parse(t.record).plugins.contains("one/index.ts"));
        t.files = all_there; t.unseen.clear(); t.end(); t.start();
        check("... back again: it runs without a question", t.ran("one/index.ts") && !t.asks("one/index.ts"));
        auto why = [&] { return text_of(t.stub("one"), "off"); };
        t.end();
        t.unseen = {"one"}; t.files = without; t.away = {{"one", "one/", "It isn't there.", false}, {"new", "new/", "Nobody knows it.", false}};
        t.start(); t.end(); t.start();
        check("not there at a start: a card says why, and a link that nobody knows has none", why() == "It isn't there." && t.stub("new").is_null() && t.ran("b.js"));
        check("... its card stays while others change", t.change({{"/u/b.js", "b2"}}) && !t.stub("one").is_null());
        t.unseen.clear(); t.away.clear();
        check("... back while Discord runs: it runs without a question, and the card is gone", t.change(all_there) && t.l.step().ok && t.ran("one/index.ts") && t.stub("one").is_null());
        t.unseen = {"one"}; t.cards = {{"one", "one/", "No permission.", false}};
        check("nobody may look into its folder any more: it stops, and a card says why", t.change(without) && t.logged() == "unload A" && why() == "No permission." && parse(t.record).plugins.contains("one/index.ts"));
        check("... the same at a start", (t.end(), t.start(), why() == "No permission." && t.ran("b.js")));
        t.unseen.clear(); t.cards.clear();
        check("... and with permission it runs without a question", t.change(all_there) && t.l.step().ok && t.ran("one/index.ts") && t.stub("one").is_null());
        t.unseen = {"on"};
        t.files = without; t.end(); t.start();
        check("only the whole name counts", !parse(t.record).plugins.contains("one/index.ts"));
        t.files = all_there; t.unseen.clear(); t.end(); t.start(); t.say("one/index.ts", true); t.end(); t.start();
        t.left(R"({"running":"one/index.ts"})");
        t.files = without; t.unseen = {"one"}; t.start();
        check("Discord crashed with it, and it isn't there: its yes goes, the others run", t.ran("b.js") && t.note.find("one") == std::string::npos && !t.l.host.safe && !parse(t.record).plugins.contains("one/index.ts"));
        t.files = all_there; t.unseen.clear(); t.end(); t.start();
        check("... back again: asked about first", !t.ran("one/index.ts") && t.asks("one/index.ts"));
    }
    for (bool linked : {false, true}) {
        Machine t;
        t.files = {{"/u/a.js", "a"}, {"/u/b.js", "b"}};
        t.start(); t.say("a.js", true); t.say("b.js", true);
        t.end(); t.start();
        t.left(R"({"running":"a.js"})");
        (linked ? t.settings_linked : t.settings_full) = true;
        t.start();
        check("a saved record alone cannot clear the crash", !t.note.empty() && t.l.host.safe && !t.ran("b.js") && t.disk["A"]);
        t.crash();
        t.settings_linked = t.settings_full = false;
        t.start();
        check("both saves must finish before the next plugin runs", !t.l.host.safe && !t.ran("a.js") && t.ran("b.js") && !t.disk["A"]);
    }
    {
        Machine retry;
        retry.files = {{"/u/a.js", "a"}};
        retry.start(); retry.say("a.js", true); retry.end(); retry.start();
        int attempts = 0;
        retry.l.host.write_note = [&](const std::string& text) {
            if (text.empty() && ++attempts == 1) return false;
            retry.note = text;
            return true;
        };
        retry.clock += 31; retry.l.quiet(); retry.l.quiet();
        check("a locked crash note is not retried on every tick", attempts == 1 && !retry.note.empty());
        ++retry.clock; retry.l.quiet();
        check("the next second clears the stale note", attempts == 2 && retry.note.empty());
        retry.end(); retry.start();
        retry.l.host.write_note = [&](const std::string& text) {
            if (text.empty()) { ++attempts; return false; }
            retry.note = text;
            return true;
        };
        retry.clock += 31; retry.l.quiet();
        for (int i = 0; i < 6; ++i) { ++retry.clock; retry.l.quiet(); }
        check("persistent lock: three retries and no more", attempts == 6);
        retry.end(); retry.start();
        retry.l.host.write_note = [&](const std::string& text) {
            if (text.empty() && ++attempts == 7) return false;
            retry.note = text;
            return true;
        };
        retry.clock += 31; retry.l.quiet();
        check("a new start after a failed clear", retry.l.starting("A"));
        ++retry.clock; retry.l.quiet();
        check("a pending retry cannot erase a later crash", attempts == 7 && json::parse(retry.note)["running"] == "a.js");
        retry.crash(); retry.start();
        check("a genuine crash is still caught", !retry.ran("a.js") && !retry.now["A"]);
    }
    {
        // Switched off after errors, and after a crash of Discord.
        Machine t;
        t.files = {{"/u/a.js", "a"}, {"/u/b.js", "b"}, {"/u/two.js", "2"}};
        t.start();
        for (const char* k : {"a.js", "b.js", "two.js"}) t.say(k, true);
        t.end(); t.start();
        check("the note names what runs, before it does", t.notes_at_run.size() == 3 && json::parse(t.notes_at_run[1])["running"] == "b.js" && json::parse(t.notes_at_run[1])["recent"].size() == 2);
        check("... and nobody once all have run", json::parse(t.note)["running"] == "" && json::parse(t.note)["recent"].size() == 3);
        t.clock += 29; t.l.quiet();
        check("29 seconds are not enough", !t.note.empty());
        t.clock += 2; t.l.quiet();
        check("after 30 quiet seconds the note is gone, and they are remembered", t.note.empty() && json::parse(t.record)["plugins"]["a.js"]["quiet"] == true);
        const std::string written = t.record;
        t.end(); t.start(); t.clock += 31; t.l.quiet();
        check("... for as long as the files stay the same, without writing again", t.record == written);

        check("start() is written down once", t.l.starting("A") && json::parse(t.note)["running"] == "a.js" && (t.l.idle(), !t.l.starting("A")) && json::parse(t.note)["running"] == "");
        t.flip("A", false); t.l.starting("A"); t.flip("A", true);
        check("... for each time it is switched on", t.l.starting("A"));
        t.crash(); t.start();
        check("crashed in one's code: that one is left out, the others run", !t.ran("a.js") && t.ran("b.js") && t.ran("two.js") && !t.now["A"] && t.now["B"]);
        check("... its page and a notice say so, and it is no question", t.l.page_note("A").find("crashed while it was starting") != std::string::npos && t.problem("a.js") == "start" && !t.l.answer("a.js", t.l.items[0].files.hash, true));
        t.end(); t.start();
        check("... also at the next start, where nobody is told again", !t.ran("a.js") && !t.l.page_note("A").empty() && t.problem("a.js").empty());
        t.flip("A", true);
        check("switched on: it runs at once, and the sentence is gone", t.ran("a.js") && t.l.page_note("A").empty());
        t.end(); t.start();
        check("... and stays", t.ran("a.js") && t.l.page_note("A").empty());

        t.end(); t.files["/u/b.js"] = "new"; t.start(); t.say("b.js", true); t.end(); t.start();
        t.crash(); t.start();
        check("crashed soon after: the one that hasn't been quiet yet", t.ran("a.js") == false && !t.ran("b.js") && t.ran("two.js"));   // (a.js ran again without 30 quiet seconds, too)
        check("... which its page says as a maybe", t.l.page_note("B").find("may be the reason") != std::string::npos && t.problem("b.js") == "soon");
        t.clock += 31; t.l.quiet(); t.end(); t.start(); t.crash(); t.start();
        check("crashed soon after, all were quiet before: none of them runs", !t.ran("two.js") && !t.now["T1"] && !t.now["T2"]);
        t.flip("T2", true);
        check("... switched on, only that plugin of the file is on", t.ran("two.js") && !t.now["T1"] && t.l.page_note("T2").empty() && !t.l.page_note("T1").empty());

        Machine f;   // crashed in its very first run: nobody knows its plugins yet
        f.start(); f.say("a.js", true); f.left(R"({"running": "a.js", "recent": ["a.js"]})"); f.start();
        check("crashed in its first run: left out under its file's name", !f.ran("a.js") && !f.stub("a.js").is_null() && !f.l.page_note("a.js").empty() && f.problem("a.js") == "start");
        f.end(); f.start();
        check("... and at the next start", !f.ran("a.js") && f.problem("a.js").empty());
        f.flip("a.js", true);
        check("... until it is switched on", f.ran("a.js") && f.now["A"]);
        f.end(); f.start();
        check("... which counts from then on", f.ran("a.js") && f.now["A"] && f.l.page_note("A").empty());

        f.left(R"({"running": "a.js"})"); f.settings_linked = true; f.start();
        f.l.sync("A");
        check("the settings can't be changed: it stays out all the same", !f.ran("a.js") && f.l.runs_next("A") == nullptr);
        f.settings_linked = false; f.flip("A", false); f.flip("A", true);
        check("... recovery waits for the next start even after toggling", !f.ran("a.js") && !f.note.empty());
        f.crash(); f.start();
        check("... recovery finishes when the switch can be saved", !f.ran("a.js") && !f.l.host.safe && f.note.empty());
        f.flip("A", true);
        check("... now it can start again", f.ran("a.js"));

        f.left(R"({"running": "a.js"})"); f.files["/u/a.js"] = "other"; f.start();
        check("other files than the ones that crashed: asked about as always", f.asks("a.js") && f.problem("a.js").empty() && f.note.empty());
        f.say("a.js", true); f.left(R"({"running": "a.js"})"); f.safe = true; f.start();
        check("a start without plugins leaves the note for the next one", !f.note.empty() && !f.ran("a.js"));
        f.safe = false; f.crash(); f.start();
        check("... which reads it", !f.ran("a.js") && f.note.empty());
        for (const char* odd : {"", "{", "[]", R"({"running": 5, "recent": "a.js"})", R"({"recent": [1, null]})", R"({"running": "gone.js"})"}) {
            Machine o; o.start(); o.say("a.js", true); o.left(odd); o.start();
            check("a damaged note, or one about a file that is gone, blames nobody", o.ran("a.js"));
        }

        Machine e;
        e.own = {"Own"}; e.start(); e.say("a.js", true); e.end(); e.start();
        check("errors: only a plugin of the user's that is on", !e.l.cut("Own", "x") && !e.l.cut("None", "x") && e.now["A"]);
        check("... it is off, on the disk, and its page has the last error", e.l.cut("A", "x is not a function\nat line 5") && !e.now["A"] && !e.disk["A"] &&
              e.l.page_note("A") == "A is switched off: it had 5 errors or timeouts within a minute. The last one: x is not a function at line 5");
        e.l.sync("A"); e.end(); e.start();
        check("... at the next start too", !e.ran("a.js") && e.l.page_note("A").find("5 errors") != std::string::npos);
        e.flip("A", true);
        check("... until it is switched on", e.ran("a.js") && e.l.page_note("A").empty());
        json bent = json::parse(e.record);
        for (const char* odd : {"5", R"({"A": 5})", R"({"A": {"why": 5}})", R"({"A": {"why": "errors", "text": []}})"}) {
            bent["plugins"]["a.js"]["cut"] = json::parse(odd);
            check("a record with an odd reason is a damaged one", parse(bent.dump()).plugins.empty());
        }
    }

    {
        // Which one wins: the user's or Cinder's of the same name.
        auto found = [](const char* src) { std::string s; for (const Written& w : written_plugins(src)) s += w.name + "=" + w.version + " "; return s; };
        check("name and version as plain text", found("export default definePlugin({ name: \"A\", version: '1.2.0', start() {} })") == "A=1.2.0 ");
        check("a quote in a pattern before the declaration", found(R"(const quote = /'/; definePlugin({ name: "QuickMention", version: "2.0.0" });)") == "QuickMention=2.0.0 ");
        check("patterns in the plugin's own fields", found(R"(definePlugin({ match: /[/'",}]/g, name: "A", test() { return /'\//; }, version: "2" }))") == "A=2 ");
        check("a slash for division leaves the declaration alone", found(R"(const n = 6 / 2; definePlugin({ ratio: n / 2, name: 'A', version: '2' }))") == "A=2 ");
        check("division after a non-null assertion", found(R"(const n = value! / 2; definePlugin({ name: 'A', version: '2' }))") == "A=2 ");
        check("negation before a pattern", found(R"(const n = !/'/.test(text); definePlugin({ name: 'B', version: '3' }))") == "B=3 ");
        check("a pattern does not declare a plugin", found(R"(const text = /definePlugin({ name: 'Other' })/;)").empty());
        check("... in any order, with comments and quoted names", found("definePlugin ( { // name: \"No\"\n \"version\": `2`, /* name: \"No\" */ start() { return { name: \"No\" }; }, 'name' : \"B\" } )") == "B=2 ");
        check("... not what stands inside something else", found("const x = { name: \"No\" }; definePlugin({ options: { name: \"No\", version: \"9\" }, commands: [{ name: \"No\" }], name: \"C\" })") == "C= ");
        check("... nor what is only part of a value", found("definePlugin({ name: \"C\" + x, version: \"1\" + y }); definePlugin({ name: x ? \"D\" : \"E\" }); definePlugin({ name, version: \"3\" }); definePlugin(p)").empty());
        check("... nor in a text or a comment", found("'definePlugin({ name: \"A\" })'; // definePlugin({ name: \"B\" })\n myDefinePlugin({ name: \"C\" })").empty());
        check("two in one file", found("definePlugin({ name: \"A\", version: \"1\" }); definePlugin({ version: \"2\", name: \"B\" })") == "A=1 B=2 ");
        for (const char* odd : {"definePlugin({", "definePlugin({ name: \"", "definePlugin({ name: \"A", "definePlugin", "definePlugin(", "\\", "\"", "definePlugin({ name: \"\\", "/*", "//"}) check("cut off anywhere: it ends", found(odd).empty());
        check("compared number by number", higher("1.10.0", "1.9.9") && higher("2", "1.9.9") && higher("1.0.1", "1.0") && !higher("1.0.0", "1") && !higher("1.0.0", "1.0.0") && !higher("0.9", "1.0.0"));
        for (const char* odd : {"", "1.", ".1", "v2", "2.0-beta", "1.2.3.4.5", "9999999999", "1..2", " 2"}) check("no version: never higher", version_of(odd).empty() && !higher(odd, "0"));

        Machine t;
        t.own = {"Ours", "Settings", "Plain"}; t.own_versions = {{"Ours", "1.2.0"}};
        t.files = {{"/u/x.js", "definePlugin({ name: \"Ours\", version: \"1.3.0\" })"}};
        t.defines = {{"x.js", {"Ours"}}};
        t.disk = {{"Ours", false}};
        t.start();
        json q = t.l.questions();
        check("a higher version: asked, and the question names what it replaces", t.asks("x.js") && q[0]["replaces"] == json::array({{{"name", "Ours"}, {"version", "1.3.0"}, {"ours", "1.2.0"}}}));
        check("... until then Cinder's is used", t.l.is_own("Ours") && !t.stub("x.js").is_null() && t.l.page_note("Ours").empty());
        t.say("x.js", true); t.end(); t.start();
        check("allowed: it runs, is told what it may replace, and is on", t.ran("x.js") && t.may == std::map<std::string, std::string>{{"Ours", "1.3.0"}} && !t.l.is_own("Ours") && t.now["Ours"]);
        check("... its page says it", t.l.page_note("Ours") == "This replaces Cinder's own plugin. Yours is 1.3.0, Cinder's is 1.2.0.");
        const json ours = json::array({{{"name", "Ours"}, {"description", "Cinder's"}}, {{"name", "Plain"}}}), now = json::array({{{"name", "Ours"}, {"description", "mine"}}, {{"name", "Plain"}}});
        auto shows = [&](const json& list) { std::string s; for (const json& p : list) s += text_of(p, "name") + (flag_of(p, "user") ? "(user) " : " "); return s; };
        check("... and it is on the page once, as the user's", shows(t.l.page(ours, now)) == "Plain Ours(user) ");
        t.flip("Ours", false); t.end(); t.start();
        check("off: not loaded, and still in its place", !t.ran("x.js") && !t.l.is_own("Ours") && shows(t.l.page(ours, ours)) == "Plain Ours(user) " && !t.l.page_note("Ours").empty());
        t.flip("Ours", true);
        check("... switched on: the user's runs", t.ran("x.js"));
        t.end(); t.cut = {"x.js"}; t.defines["x.js"] = {}; t.start();
        check("it can't start: Cinder's is there again, and the file has a card with the reason", t.l.is_own("Ours") && shows(t.l.page(ours, ours)) == "Ours Plain x.js(user) " && t.l.page_note("x.js").find("can't start") != std::string::npos);
        t.cut.clear(); t.defines["x.js"] = {"Ours"}; t.end(); t.start();
        check("... repaired: it takes over again", !t.l.is_own("Ours") && t.now["Ours"]);

        t.end(); t.own_versions["Ours"] = "1.3.0"; t.start();
        check("an update of Cinder has the same version: Cinder's is used, nobody is asked", !t.ran("x.js") && !t.asks("x.js") && t.l.is_own("Ours") && t.now["Ours"]);
        auto about = [](Machine& m, const char* name) { for (const json& p : m.l.page(json::array(), json::array())) if (p["name"] == name) return text_of(p, "off"); return std::string("no card"); };
        check("... the file's card says why, and has no switch", t.stub("x.js")["off"] == "Cinder already has this plugin, so this file doesn't run." && about(t, "x.js") == text_of(t.stub("x.js"), "off"));
        t.dev = true;
        check("... in development mode also what about the versions", about(t, "x.js") == "Cinder already has this plugin, so this file doesn't run. Cinder's own Ours is used: it is 1.3.0, and this one is 1.3.0.");
        t.dev = false;
        t.end(); t.own_versions["Ours"] = "1.2.0"; t.start();
        check("... back again: still allowed", t.ran("x.js") && !t.l.is_own("Ours"));

        auto off_for = [&](const char* src) { Machine o; o.dev = true; o.own = t.own; o.own_versions = t.own_versions; o.files = {{"/u/x.js", src}}; o.defines = {{"x.js", {"Ours"}}}; o.start(); return o.asks("x.js") || o.ran("x.js") ? std::string("asks") : text_of(o.stub("x.js"), "off"); };
        check("no version", off_for("definePlugin({ name: \"Ours\" })").find("higher than 1.2.0, as in: version: \"1.3.0\"") != std::string::npos);
        check("a part of Cinder", off_for("definePlugin({ name: \"Settings\", version: \"9\" })").find("no other plugin can replace") != std::string::npos);
        check("one of Cinder's without a version has 1.0.0", off_for("definePlugin({ name: \"Plain\", version: \"1.0.0\" })").find("it is 1.0.0") != std::string::npos && off_for("definePlugin({ name: \"Plain\", version: \"1.0.1\" })") == "asks");

        Machine n;   // the name isn't Cinder's yet
        n.files = t.files; n.defines = t.defines; n.start(); n.say("x.js", true); n.end(); n.start();
        check("a name of its own needs no version", n.ran("x.js") && n.now["Ours"]);
        n.end(); n.own = {"Ours"}; n.start();
        check("an update of Cinder brings a plugin of that name: asked, as nobody has allowed that", !n.ran("x.js") && n.asks("x.js") && n.l.is_own("Ours"));
        n.say("x.js", true); n.end(); n.start();
        check("... and allowed", n.ran("x.js") && !n.l.is_own("Ours"));
        json bent = json::parse(n.record);
        bent["plugins"]["x.js"]["replaces"] = json::array({5});
        check("an odd list of replacements: a damaged entry", parse(bent.dump()).plugins.empty());
        n.end(); n.files["/u/x.js"] = "const n = 'Ours'; definePlugin({ name: n })"; n.start(); n.say("x.js", true); n.end(); n.start();
        check("a name that isn't written there: it may replace nothing", n.ran("x.js") && n.may.empty() && n.l.is_own("Ours"));

        // ---- Cinder's own is used, and the user is told so
        std::list<Machine> made;   // (a Machine stays where it was made: its Loader knows that place)
        auto with = [&](const std::string& src, bool safe = false) -> Machine& { Machine& o = made.emplace_back(); o.safe = safe; o.own = t.own; o.own_versions = t.own_versions; o.files = {{"/u/x.js", src}}; o.defines = {{"x.js", {"Ours"}}}; o.start(); return o; };
        auto none = [](const std::string&) { return std::string(); };
        for (const char* src : {"definePlugin({ name: \"Ours\" })", "definePlugin({ name: \"Ours\", version: \"1.2.0\" })", "definePlugin({ name: \"Ours\", version: \"1.0\" })", "definePlugin({ name: \"NoTrack\", version: \"99.0.0\" })"}) {
            Machine& o = with(src);
            if (std::string(src).find("NoTrack") != std::string::npos) { o.end(); o.own.insert("NoTrack"); o.start(); }
            const json all = o.l.questions();
            check("no question: what Cinder has", !o.ran("x.js") && all.size() == 1 && all[0]["ours"].size() == 1 && all[0]["also"].empty() && !all[0].contains("problem"));
            Questions q;
            check("... a card at the top of Plugins", q.set(all, none) && draw(q, 1000).size() == 1);
            const Shown s = draw(q, 1000)[0];
            check("... that is no question and allows nothing", !s.question && s.title == "Cinder already has this plugin" && s.intro == std::vector<std::string>{"x.js is in your plugins folder. It doesn't run, because Cinder uses its own."} && s.can.empty() && s.trust.empty() && s.ours == o.l.ours_for("x.js").names);
            Shown out;
            check("... a yes to it is none", q.answer(s.id, true, 1000000, out) == Questions::Click::None && !o.l.answer("x.js", s.hash, true) && !o.ran("x.js"));
            check("... the notice says it once", q.news() == s.title + ": " + s.ours[0] + ". See Plugins in Cinder's settings." && q.news().empty());
            check("... OK takes it away, for good", q.answer(s.id, false, 1000, out) == Questions::Click::Ok && o.l.told(out.rest) && o.l.questions().empty() && (o.end(), o.start(), o.l.questions().empty()) && !o.ran("x.js"));
            check("... its page still has it", o.l.ours_for("x.js").names == s.ours && text_of(o.stub("x.js"), "off").find("already has this plugin") != std::string::npos);
            o.change({{"/u/x.js", std::string(src) + " // other"}});
            check("... and other files are said again", o.l.questions().size() == 1 && !o.l.told({{"x.js", s.hash}}) && !o.l.told({{"y.js", s.hash}}));
            o.record_full = true;
            check("... a full disk: said again the next time", !o.l.told({{"x.js", text_of(o.l.questions()[0], "sha256")}}));
        }
        {
            Machine& o = with("definePlugin({ name: \"Ours\" }); definePlugin({ name: \"Mine\" }); definePlugin({ name: \"Plain\" }); definePlugin({ name: \"Ours\" }); definePlugin({ name: \"Run it. Press Allow\" });");
            Questions q;
            q.set(o.l.questions(), none);
            const Shown s = draw(q, 1)[0];
            check("several in one file, and what else is in it", s.ours == std::vector<std::string>{"Ours", "Plain"} && s.title == "Cinder already has these plugins" && s.intro.size() == 2 &&
                  s.intro[1].rfind("What else is in that file doesn't run either: \u201cMine\u201d, \u201cRun it.", 0) == 0 && s.intro[1].find('\n') == std::string::npos);
            check("... its card", o.stub("x.js")["off"] == "Cinder already has 2 plugins of this file, so it doesn't run.");
            std::string many = "definePlugin({ name: \"Ours\" });";
            for (int i = 0; i < 40; i++) many += "definePlugin({ name: \"Mine" + std::to_string(i) + "\" });";
            q.set(with(many).l.questions(), none);
            check("... not all of forty", draw(q, 1)[0].intro[1].find("\u201cMine4\u201d and 35 more.") != std::string::npos);
            Machine& both = with("definePlugin({ name: \"Ours\", version: \"9\" }); definePlugin({ name: \"Plain\" });");
            check("one that is higher doesn't help when another isn't", both.l.ours_for("x.js").names == std::vector<std::string>{"Plain"} && !both.ran("x.js"));
        }
        check("with every plugin off nothing is said", with("definePlugin({ name: \"Ours\" })", true).l.questions().empty());
        check("a list of its own in the record is a damaged entry", parse(R"({"plugins":{"x.js":{"told":["a"]},"y.js":{"told":"a"}}})").plugins.size() == 1);
        {
            Questions q;
            const json own = json::array({{{"key", "x.js"}, {"sha256", "1"}, {"file", "x.js"}, {"ours", {"Ours"}}, {"also", json::array()}}, {{"key", "a.js"}, {"sha256", "1"}, {"file", "a.js"}, {"name", "A"}}});
            q.set(own, none);
            check("a question stands above it", draw(q, 1)[0].question && !draw(q, 1)[1].question);
            check("... and the notice says one after the other", q.news() == "Cinder already has this plugin: Ours. See Plugins in Cinder's settings." && q.news().rfind("Run A? Decide", 0) == 0 && q.news().empty());
        }

        {   // somebody's whole folder of them
            Machine& o = with("definePlugin({ name: \"Ours\" })");
            o.files["/u/a.js"] = "definePlugin({ name: \"Mine\" })";
            for (int i = 0; i < 30; i++) o.files["/u/many" + std::to_string(i) + ".js"] = "definePlugin({ name: \"Ours\" }); // " + std::to_string(i);
            o.end(); o.start();
            Questions q;
            q.set(o.l.questions(), none);
            check("many: one notice for all of them, and then the question", q.news() == "31 files in your plugins folder don't run. See Plugins in Cinder's settings." && q.news().rfind("Run a.js? Decide", 0) == 0 && q.news().empty());
            const auto cards = draw(q, 1);
            check("... the question, some cards, and one for the others", cards.size() == 1 + kCards + 1 && cards[0].question && cards[kCards].title == "Cinder already has this plugin" &&
                  cards.back().title == "27 more files in your plugins folder don't run" && !cards.back().question && cards.back().ours.empty());
            Shown out;
            check("... which allows nothing", q.answer(cards.back().id, true, 1000000, out) == Questions::Click::None);
            o.log.clear();
            check("... OK is for all of them, saved once", q.answer(cards.back().id, false, 1, out) == Questions::Click::Ok && out.rest.size() == 27 && o.l.told(out.rest) && o.log == std::vector<std::string>{"record"} && o.l.questions().size() == 1 + kCards);
            check("... and counts once", q.answer(cards.back().id, false, 1, out) == Questions::Click::None);
            q.set(o.l.questions(), none);
            check("... the others stay, and nothing is said again", draw(q, 2).size() == 1 + kCards && !draw(q, 2).back().ours.empty() && q.news().empty());
            o.end(); o.start();
            check("... also after a restart", o.l.questions().size() == 1 + kCards);
            auto files = o.files;
            files["/u/more.js"] = "definePlugin({ name: \"Ours\" }); // more";
            o.change(files);
            q.set(o.l.questions(), none);
            check("one more has a card of its own", draw(q, 3).size() == 1 + kCards + 1 && !draw(q, 3).back().ours.empty() && q.news() == "Cinder already has this plugin: Ours. See Plugins in Cinder's settings.");
        }

        // ---- what is said about Cinder's own, by what it can do in this Discord
        using own_instead::How;
        auto offer = [](own_instead::Mine m, How how = How::Same) { const own_instead::Offer o = own_instead::offer(m, how); std::string s; for (const std::string& l : o.lines) s += l + "|"; return s + o.button; };
        own_instead::Mine m{"Ours", true};
        check("off, and it can be turned on", offer(m) == "Cinder has its own Ours. You can turn it on here.|Turn On Cinder's Ours", offer(m));
        check("one for the same thing, one for a part of it", offer(m, How::Alike) == "Cinder has a plugin for the same thing: Ours. You can turn it on here.|Turn On Cinder's Ours" && offer(m, How::Partly).rfind("Cinder has a plugin for a part of it: Ours. ", 0) == 0);
        m.part = "Works in part on Linux so far: see its page"; m.note = "Not available on Linux yet: a\nNot available on Linux yet: b";
        check("in part: what is missing, and the button", offer(m) == "Cinder has its own Ours. You can turn it on here.|Works in part on Linux so far:|\u2022 Not available on Linux yet: a|\u2022 Not available on Linux yet: b|Turn On Cinder's Ours", offer(m));
        m.note = "1\n2\n\n3\n4\n5\n6";
        check("... four lines of it", offer(m).find("\u2022 4|and 2 more|") != std::string::npos, offer(m));
        m.note.clear();
        check("... or none", offer(m).find("so far.|Turn") != std::string::npos, offer(m));
        m.on = true;
        check("on: no button", offer(m) == "Cinder has its own Ours. It's already on.|Works in part on Linux so far.|", offer(m));
        m.off = "Does nothing on Linux yet. Missing: a part of Discord.";
        check("nothing on this system: no button, and why", offer(m) == "Cinder has its own Ours, but it does nothing on Linux yet. Missing: a part of Discord.|", offer(m));
        m.off = "Off in this version of Discord: it changed. It comes back by itself.";
        check("off in this version: no button", offer(m) == "Cinder has its own Ours, but it is off in this version of Discord: it changed. It comes back by itself.|", offer(m));
        m.off = "Something else.";
        check("any other reason", offer(m) == "Cinder has its own Ours. It can't be turned on here: Something else.|", offer(m));
        own_instead::Mine always{"Ours", true}, users{"Ours", true}, away{"Ours"};
        always.required = users.users = true;
        check("always on, a file of the user's in its place, or not on the page", offer(always) == "Cinder has its own Ours. It is always on.|" && offer(users).find("takes its place.|") != std::string::npos && offer(away) == "Cinder has its own Ours.|");
    }

    {
        // Plugins that were made for BetterDiscord.
        const std::string head = "/**\n * @name MothLamp\n * @author Alice\n * @version 1.0.0\n */\n", body = "module.exports = class { start() { BdApi.DOM.addStyle('a', 'b{}'); } stop() {} };\n";
        auto is = [](const std::string& file, const std::string& src) { const betterdiscord::Found f = betterdiscord::look(file, src); return f.is ? f.name : std::string("no"); };
        check("the comment at its top, and what it starts from", is("a.js", head + body) == "MothLamp");
        check("... after a byte order mark, with other line ends", is("a.js", "\xEF\xBB\xBF\r\n/**\r\n * @name  Moth Lamp \r\n */\r\nmodule.exports = {}") == "Moth Lamp", is("a.js", "\xEF\xBB\xBF\r\n/**\r\n * @name  Moth Lamp \r\n */\r\nmodule.exports = {}"));
        check("... or only BdApi", is("a.js", head + "const { Data } = new BdApi('MothLamp');") == "MothLamp");
        check("... or by its file's name", is("dir/MothLamp.plugin.js", "//META{\"name\":\"x\"}*//\nclass MothLamp { start() { BdApi.a(); } }") == "MothLamp" && is("MothLamp.PLUGIN.js", body) == "MothLamp");
        for (const char* other : {"definePlugin({ name: \"MothLamp\" })", "export default definePlugin({})", "const x = module.exports; definePlugin({ name: \"MothLamp\" }); BdApi.a()"})
            check("a plugin for Cinder or Vencord is none", is("a.js", head + other) == "no" && is("MothLamp.plugin.js", head + other) == "no");
        check("... nor is any other file", is("a.js", body) == "no" && is("a.js", "// @name x\n" + body) == "no" && is("a.js", head + "start()") == "no" && is("a.js", head + "myBdApi(); BdApis()") == "no" && is(".plugin.js", body) == "no" && is("a.plugin.ts", body) == "no" && is("a.js", "") == "no" && is("a.js", "/*") == "no" && is("a.js", "/* @name") == "no" && is("a.js", "/* @name\n*/" + body) == "no" && is("a.js", "/* @names x */" + body) == "no");
        check("a word in the comment says nothing about the code", is("a.js", "/**\n * @name MothLamp\n * Not for BdApi, module.exports\n */\nstart()") == "no" && is("a.js", "/**\n * @name MothLamp\n * as definePlugin\n */\n" + body) == "MothLamp");
        check("a name isn't longer than 100 letters", is("a.js", "/* @name " + std::string(5000, 'x') + "\n*/" + body).size() == 100);
        auto why = [&](const std::string& code) { return betterdiscord::look("a.js", head + "module.exports = 1;" + code).why; };
        check("what it needs", why("BDFDB_Global.a; BdApi.Patcher") == "It needs a library that only BetterDiscord has." && why("BdApi.Patcher.after()").rfind("It changes Discord's web app.", 0) == 0 &&
              why("document.body").rfind("It changes the web page", 0) == 0 && why("BdApi.DOM.addStyle()").rfind("It only has styles", 0) == 0 && why("BdApi.Data.load()") == "It needs functions that only BetterDiscord has.");

        const json have = json::parse(R"({"same": {"MothLamp": ["Ours", "Gone"], "Moth Two": ["Ours", "Plain"]}, "part": {"HalfMoth": ["Ours"]}, "x": 1})");
        const std::set<std::string> cinders = {"Ours", "Plain", "SpotIt"};
        auto own = [&](const json& list, const std::string& name) { const betterdiscord::Own o = betterdiscord::own(list, name, cinders); std::string s = o.part ? "part" : "same"; for (const std::string& n : o.names) s += " " + n; return s; };
        check("what Cinder has: only its own, in any letters, without spaces", own(have, "mothlamp") == "same Ours" && own(have, "MothTwo") == "same Ours Plain" && own(have, "Half Moth") == "part Ours" && own(have, "spot it") == "same SpotIt" && own(have, "Other") == "same" && own(have, "") == "same");
        for (const char* odd : {"[]", "1", "{\"same\": []}", "{\"same\": {\"Other\": 1}}", "{\"same\": {\"Other\": [1, {}]}}"}) check("... from any list", own(json::parse(odd), "Other") == "same");
        check("... nor from none", own(json(json::value_t::discarded), "Ours") == "same Ours");
        check("in one sentence", betterdiscord::also(have, "MothLamp") == " Cinder has something for the same thing: Ours, Gone. Look under Plugins." && betterdiscord::also(have, "HalfMoth").rfind(" Cinder has something for a part of it: Ours.", 0) == 0 && betterdiscord::also(have, "Ours").empty());

        auto none = [](const std::string&) { return std::string(); };
        auto prepare = [&](Machine& t, const std::string& src) {
            t.own = {"Ours", "Plain"};
            t.files = {{"/u/MothLamp.plugin.js", src}};
            t.defines = {{"MothLamp.plugin.js", {"MothLamp"}}};
            t.have = have.dump();
            t.start();
        };
        for (const bool dev : {false, true}) {
            Machine t;
            t.dev = dev;
            prepare(t, head + body);
            const json all = t.l.questions();
            check("never run and never asked about", !t.ran("MothLamp.plugin.js") && all.size() == 1 && all[0]["other"] == true && all[0]["ours"] == json::array({"Ours"}) && !t.say("MothLamp.plugin.js", true) && !t.l.can_live("MothLamp.plugin.js"));
            check("... its page says it", t.stub("MothLamp.plugin.js")["off"] == betterdiscord::kIs && t.l.ours_for("MothLamp.plugin.js").names == std::vector<std::string>{"Ours"} && !t.l.read_for("MothLamp.plugin.js"));
            Questions q;
            q.set(all, none);
            const Shown s = draw(q, 1)[0];
            check("... and a card, with no question", s.card && !s.question && s.title == "This is a BetterDiscord plugin. Cinder can't run those." && s.how == own_instead::How::Alike && s.ours == std::vector<std::string>{"Ours"} && s.intro == std::vector<std::string>{"MothLamp.plugin.js is in your plugins folder. It doesn't run."});
            check("... the notice says it once", q.news() == "Cinder can't run MothLamp.plugin.js, a BetterDiscord plugin. See Plugins in Cinder's settings." && q.news().empty());
            t.flip("MothLamp.plugin.js", true); t.flip("MothLamp", true); t.l.step(); t.end(); t.start();
            check("... a switch in the settings file doesn't run it", !t.ran("MothLamp.plugin.js"));
            check("... OK, and it isn't said again", t.l.told({{"MothLamp.plugin.js", s.hash}}) && t.l.questions().empty() && (t.end(), t.start(), t.l.questions().empty()) && !t.ran("MothLamp.plugin.js"));
            check("it is one for Cinder now: asked", t.change({{"/u/MothLamp.plugin.js", "definePlugin({ name: \"MothLamp\" })"}}) && t.asks("MothLamp.plugin.js") && !t.l.questions()[0].contains("other") && t.say("MothLamp.plugin.js", true) && t.l.step().any && t.ran("MothLamp.plugin.js"));
            t.end(); t.files["/u/MothLamp.plugin.js"] = head + body; t.start();
            check("... and allowed once, one for BetterDiscord again: it doesn't run", !t.ran("MothLamp.plugin.js") && t.stub("MothLamp.plugin.js")["off"] == betterdiscord::kIs);
        }
        {
            Machine t;
            prepare(t, "/* @name Nobody\n*/ module.exports = () => BdApi.Patcher.after();");
            Questions q;
            q.set(t.l.questions(), none);
            check("nothing of Cinder's for it: what it needs", draw(q, 1)[0].ours.empty() && draw(q, 1)[0].intro.back() == "It changes Discord's web app. The new app has none." && t.stub("MothLamp.plugin.js")["off"] == std::string(betterdiscord::kIs) + " It changes Discord's web app. The new app has none.");
            Machine h;
            prepare(h, "/* @name HalfMoth\n*/ module.exports = () => BdApi.Patcher.after();");
            q.set(h.l.questions(), none);
            check("something for a part of it", draw(q, 1)[0].how == own_instead::How::Partly && draw(q, 1)[0].intro.size() == 1);
            Machine f;
            f.own = {"Ours"};
            f.files = {{"/u/moth/index.js", head + body}};
            f.start();
            check("in a folder too, and with no list at all", f.l.questions().size() == 1 && f.stub("moth/index.js")["off"].get<std::string>().find("It only has styles") != std::string::npos);
            Machine n;
            prepare(n, head + "definePlugin({ name: \"Ours\" }); BdApi.a();");
            check("one that calls definePlugin is not", n.l.questions().size() == 1 && n.l.questions()[0]["other"] == false && n.asked_have == 0);
        }
    }

    {
        // The folder changes while Discord runs.
        using Files = std::map<std::string, std::string>;
        Machine t;
        t.files = {{"/u/a.js", "1"}};
        t.start(); t.say("a.js", true);
        check("a yes: it waits for its turn", t.l.waits() && !t.ran("a.js"));
        auto s = t.l.step();
        check("... and runs without a restart, on, with its own name on the page", s.any && s.ok && !s.live && s.names == std::vector<std::string>{"A"} && t.ran("a.js") && t.now["A"] && t.l.stubs.empty() && !t.l.waits());
        check("... once", !t.l.step().any && t.l.questions().empty());
        check("nothing has changed: nothing happens", !t.change({{"/u/a.js", "1"}}) && t.logged().empty());

        check("changed: asked, and the old one keeps running", t.change({{"/u/a.js", "2"}}) && t.asks("a.js") && t.logged().empty() && !t.l.waits() && t.l.page_note("A").find("keep running") != std::string::npos);
        const std::string second = t.l.questions()[0]["sha256"];
        t.change({{"/u/a.js", "3"}});
        check("changed again: one question, for the newest files", t.l.questions().size() == 1 && t.asks("a.js"));
        check("... an answer for the ones before counts for nothing", !t.l.answer("a.js", second, true));
        t.say("a.js", true); s = t.l.step();
        check("allowed: the new one takes over", s.ok && t.logged() == "run a.js" && t.before == std::vector<std::string>{"A"} && t.now["A"] && t.l.page_note("A").empty() && t.l.page(json::array(), json::array({{{"name", "A"}}})).size() == 1);
        t.change({{"/u/a.js", "4"}}); t.change({{"/u/a.js", "3"}});
        check("changed and back: no question", t.l.questions().empty() && t.l.page_note("A").empty());
        t.change({{"/u/a.js", "4"}}); t.say("a.js", false);
        check("refused: the old one stops too, and the file has a card", t.logged() == "unload A" && !t.now["A"] && !t.stub("A").is_null() && !t.l.waits() && t.l.refreshed);
        t.flip("A", true);
        check("... switched on: asked", t.asks("a.js"));
        t.say("a.js", true); s = t.l.step();
        check("... allowed: runs", s.ok && t.ran("a.js") && t.now["A"] && t.l.stubs.empty());

        t.change({{"/u/a.js", "5"}}); t.cut = {"a.js"}; t.say("a.js", true); s = t.l.step();
        check("the new files have an error: the old ones keep running, and the page says it", s.any && !s.ok && s.kept && s.name == "A" && t.logged() == "run a.js" && t.l.page_note("A").find("have an error. The ones from before keep running. index.tsx, line 12") != std::string::npos);
        t.cut.clear(); t.change({{"/u/a.js", "6"}}); t.say("a.js", true); s = t.l.step();
        check("... repaired", s.ok && t.l.page_note("A").empty());

        check("a new file: asked", t.change({{"/u/a.js", "6"}, {"/u/b.js", "b"}}) && t.asks("b.js") && !t.stub("b.js").is_null() && t.logged().empty());
        t.say("b.js", true); t.l.step();
        check("... allowed: runs beside the other", t.logged() == "run b.js" && t.now["B"]);
        check("files are gone: the plugin is", t.change({{"/u/b.js", "b"}}) && t.logged() == "unload A" && t.now["A"] && !parse(t.record).plugins.contains("a.js"));
        t.l.sync("A");
        check("... back again: a new one, asked", t.change({{"/u/a.js", "6"}, {"/u/b.js", "b"}}) && t.asks("a.js"));
        t.listed = false;
        check("the folder can't be read: nothing goes", !t.change({}) && t.logged().empty());
        t.listed = true;
        t.flip("B", false);
        t.change({{"/u/b.js", "b2"}});
        check("changed while it is off: no question, and the old code is gone", t.l.questions().empty() && t.logged() == "unload B" && !t.stub("B").is_null());
        t.flip("B", true);
        check("... switched on: asked", t.asks("b.js"));
        t.end(); t.start();
        check("the next start agrees", !t.ran("b.js") && t.asks("b.js"));

        // In place of one of Cinder's.
        Machine o; o.own = {"Ours"}; o.defines = {{"x.js", {"Ours"}}}; o.files = {};
        o.start();
        o.change({{"/u/x.js", "definePlugin({ name: \"Ours\", version: \"1.1.0\" })"}});
        check("a file for one of Cinder's: asked", o.asks("x.js") && o.l.is_own("Ours"));
        o.say("x.js", true); o.l.step();
        check("... allowed: in its place at once", o.may.count("Ours") && !o.l.is_own("Ours"));
        o.l.cut("Ours", "x");
        check("... switched off after errors: the page says how Cinder's own comes back", o.l.page_note("Ours").find("Yours is 1.1.0") != std::string::npos && o.l.page_note("Ours").find("take the file out of the plugins folder") != std::string::npos);
        check("... gone: Cinder's is back", o.change({}) && o.logged() == "unload Ours" && o.l.is_own("Ours"));

        // The first question uses the file name, even for an archive with a single enclosing folder.
        {
            Loader l;
            Loader::Item item;
            item.files.key = "example/index.tsx";
            item.files.hash = "same";
            item.files.item = "example.zip";
            item.files.zip = true;
            item.question.ask();
            l.items.push_back(item);
            const auto first = l.questions().at(0);
            check("first zip question names the archive", first["file"] == "example.zip" && first["name"] == "example.zip");
            l.items[0].files.item = std::string(80, 'a') + ".ZIP";
            check("the zip suffix survives shortening", l.questions()[0]["file"] == std::string(55, 'a') + "\u2026.ZIP");
        }
        // A folder and its zip have the same key and checksum. Only the item
        // changes. A confirmation for the previous item must stop working.
        {
            Machine z;
            const char* key = "pair/index.ts";
            z.defines = {{key, {"Pair"}}};
            z.files = {{"/u/pair/index.ts", "1"}};
            z.start(); z.say(key, true); z.l.step();
            auto scan = [&](bool zip) {
                Disk d = z.look();
                if (zip) d.problem = [](const std::string&) { return std::pair<std::string, std::string>{"pair.zip", ""}; };
                return z.l.refresh(begin(d, z.l.host.on), d);
            };
            const auto before = z.l.removal_key("Pair");
            z.log.clear();
            check("same code, now a zip", scan(true) && z.l.item_of("Pair") == "pair.zip" && z.l.removal_key("Pair") != before);
            z.l.set_link(key, "https://example.com/pair.zip");
            const auto packed = z.l.removal_key("Pair");
            check("only the zip has an update link", !z.l.link_of("Pair").empty() && scan(false) && z.l.link_of("Pair").empty());
            check("the folder wins without running it again", z.l.item_of("Pair") == "pair" && !z.l.waits() &&
                  z.l.questions().empty() && z.logged().empty() && !scan(false));
            check("old confirmations stay invalid", z.l.removal_key("Pair") != before && z.l.removal_key("Pair") != packed);
            z.end(); z.start();
            check("the folder still has no update link on restart", z.l.link_of("Pair").empty());
            check("the zip keeps its own link", scan(true) && !z.l.link_of("Pair").empty());
            z.files["/u/pair/index.ts"] = "2";
            check("an edit in the folder waits", scan(false) && z.asks(key) && z.l.item_of("Pair") == "pair" && z.l.link_of("Pair").empty());
            const int asked = z.changed;
            z.files["/u/pair/index.ts"] = "1";
            check("undo closes the visible question", scan(true) && z.l.questions().empty() && z.changed > asked &&
                  z.l.item_of("Pair") == "pair.zip" && !z.l.link_of("Pair").empty());
            z.files["/u/pair/index.ts"] = "3";
            check("a new folder edit waits", scan(false) && z.asks(key) && z.l.questions()[0]["file"] == "pair");
            Questions page;
            auto protects = [](const std::string&) { return std::string(); };
            page.set(z.l.questions(), protects);
            const auto folder = draw(page, 1000).at(0);
            check("same edit in a zip shows the zip name", scan(true) && z.asks(key) && z.l.questions()[0]["file"] == "pair.zip" &&
                  page.set(z.l.questions(), protects));
            const auto zip = draw(page, 3000).at(0);
            Shown answer;
            using Click = Questions::Click;
            check("an old click doesn't approve the other source", zip.id != folder.id && zip.hash == folder.hash &&
                  page.answer(folder.id, true, 3100, answer) == Click::None && page.answer(zip.id, true, 3100, answer) == Click::Soon);
            check("returning to the folder doesn't revive its old question", scan(false) && page.set(z.l.questions(), protects) &&
                  draw(page, 5000).at(0).id != folder.id);
            check("back to the zip, the same answer still needs time to read", scan(true) && page.set(z.l.questions(), protects) &&
                  page.answer(draw(page, 7000).at(0).id, true, 7000 + kReadMs, answer) == Click::Ok);
            check("the approved edit keeps the new target", z.say(key, true) && z.l.step().ok &&
                  z.l.item_of("Pair") == "pair.zip" && !z.l.link_of("Pair").empty());
        }
        {
            Machine q;
            q.start();
            const int asked = q.changed;
            check("removing a file closes its question on the page", q.asks("a.js") && q.change({}) &&
                  q.l.questions().empty() && q.changed > asked);
            q.dev = true;
            q.defines = {{"work/index.ts", {"Work"}}};
            q.change({{"/u/work/index.ts", "1"}});
            q.say("work/index.ts", true); q.l.step();
            q.change({{"/u/work/index.ts", "2"}});
            const int changed = q.changed;
            check("enabling live reload closes the pending question", q.asks("work/index.ts") && q.l.set_live("Work", true) &&
                  q.l.questions().empty() && q.changed > changed && q.l.waits());
        }

        // Editing a disabled file keeps its stub until the first enable.
        {
            Machine d;
            d.dev = true;
            const char* entry = "lazy/index.ts";
            d.defines = {{entry, {"Lazy"}}};
            d.files = {{"/u/lazy/index.ts", "1"}};
            d.start(); d.say(entry, true); d.l.step();
            check("live reload while working on a plugin", d.l.set_live("Lazy", true));
            d.flip("Lazy", false);
            d.defines[entry] = {"Lazy", "Extra"};
            check("the edit waits while switched off", d.change({{"/u/lazy/index.ts", "2"}}) &&
                  !d.l.waits() && !d.ran(entry) && !d.stub("Lazy").is_null());
            int wakes = 0;
            d.l.host.work = [&] { wakes++; };
            d.flip("Lazy", true);
            check("first enable wakes the page refresh and registers both names", d.ran(entry) && wakes == 1 &&
                  d.l.refreshed && d.l.stubs.empty() && d.l.loaded_late == std::set<std::string>{"Extra", "Lazy"});
            const auto page = d.l.page(json::array(), json::array({
                {{"name", "Lazy"}, {"flux", {"NEW_EVENT"}}, {"options", {{{"key", "changed"}, {"type", 3}}}}},
                {{"name", "Extra"}}
            }));
            check("a changed setting and event replace the remembered ones", page.size() == 2 && page[0]["loaded"] == true &&
                  page[0]["flux"] == json::array({"NEW_EVENT"}) && page[0]["options"][0]["key"] == "changed");
            d.l.sync("Lazy");
            check("the second pass has no more work", wakes == 1);
        }

        // Live reload.
        Machine v; v.dev = true;
        const char* key = "my/index.js";
        v.defines = {{key, {"My"}}, {"a.js", {"A"}}};
        auto now = [](const char* src) { return Files{{"/u/my/index.js", src}, {"/u/a.js", "1"}}; };
        v.files = now("1"); v.start(); v.say(key, true); v.l.step(); v.say("a.js", true); v.l.step();
        check("live reload: for a folder, not for a single file", v.l.can_live("My") && !v.l.can_live("A") && !v.l.set_live("A", true) && !v.l.live("My") && !v.l.can_live("Other"));
        check("... switched on", v.l.set_live("My", true) && v.l.live("My"));
        v.change(now("2"));
        check("a change runs without a question", v.l.questions().empty() && v.l.waits() && (s = v.l.step()).ok && s.live && s.name == "My" && v.logged() == "run my/index.js" && v.now["My"]);
        v.cut = {key}; v.change(now("3")); s = v.l.step();
        check("... with an error: the one before keeps running", !s.ok && s.live && s.kept && !s.problem.empty() && v.l.live("My"));
        v.cut.clear();
        check("undo the failed live edit without running it again", v.change(now("2")) && !v.l.waits() &&
              v.logged().empty() && v.l.questions().empty() && v.l.page_note("My").empty());
        check("switch live reload off after Undo", v.l.set_live("My", false));
        v.end(); v.start();
        check("the running version is still allowed after restart", v.ran(key) && !v.asks(key) && !v.l.live("My"));
        check("resume live edits", v.l.set_live("My", true));
        v.change(now("4")); v.l.step();
        v.clock += 13 * 86400; check("13 days later it is still on", v.l.live("My"));
        v.change(now("5")); v.l.step(); v.clock += 13 * 86400;
        check("... and a change counts anew", v.l.live("My"));
        v.end(); v.files = now("6"); v.start();
        check("changed while Discord was closed: runs", v.ran(key) && v.l.questions().empty());
        v.dev = false;
        check("development mode off clears the saved permission", v.l.revoke_live() && !parse(v.record).plugins[key].contains("live"));
        v.dev = true;
        check("turning development mode back on needs fresh permission", !v.l.live("My"));
        check("grant again", v.l.set_live("My", true));
        v.record_full = true;
        check("failed disable still stops live reload", !v.l.set_live("My", false) && !v.l.live("My"));
        v.record_full = false;
        check("retry saves the revocation", v.l.retry_revocation() && !parse(v.record).plugins[key].contains("live"));
        v.l.set_live("My", true);
        v.end(); v.dev = false; v.record_full = true; v.start();
        v.record_full = false;
        check("development mode was off at startup, retry clearing permission", v.l.retry_revocation() && !parse(v.record).plugins[key].contains("live"));
        v.dev = true;
        check("enable again after restart", v.l.set_live("My", true));
        v.dev = false; v.change(now("7"));
        check("development mode off: asked", !v.l.live("My") && !v.l.can_live("My") && v.asks(key) && !v.l.waits());
        v.dev = true; v.clock += 15 * 86400;
        check("two weeks without a change: off", !v.l.live("My"));
        v.l.set_live("My", true);
        check("switched on while a change waits for its answer: that is the answer", v.l.questions().empty() && v.l.waits());
        v.l.step(); v.l.set_live("My", false); v.change(now("8"));
        check("switched off: asked", v.asks(key));
        v.say(key, true); v.l.step(); v.l.set_live("My", true); v.own = {"Ours"}; v.l.own = v.own;
        v.change(now("definePlugin({ name: \"Ours\", version: \"2.0.0\" })"));
        check("a change that would replace one of Cinder's: asked all the same", v.asks(key) && !v.l.waits());
        json r = json::parse(v.record); r["plugins"][key]["link"] = "https://example.com/my.zip"; v.record = r.dump(); v.end(); v.start();
        check("one from a link: never", !v.l.can_live("My"));

        Machine stop;
        stop.dev = true;
        stop.defines = {{key, {"My"}}};
        stop.files = {{"/u/my/index.js", "1"}};
        stop.start(); stop.say(key, true); stop.l.step(); stop.l.set_live("My", true);
        stop.change({{"/u/my/index.js", "2"}});
        check("an automatic reload waits to run", stop.l.waits() != nullptr);
        stop.l.set_live("My", false);
        check("revocation before the step asks instead", !stop.l.step().ok && stop.asks(key) && stop.logged().empty());

        const Plugin m = moved({"my/index.js", "/u/my/index.js", {{"/u/my/index.js", "1"}, {"/u/lib.js", "2"}}, "h", 1}, "/u", 3);
        check("a dependency outside the chosen folder needs approval", !may_live(m, json::object()));
        auto inside = m;
        inside.files = {{inside.entry, "1"}, {inside.entry.substr(0, inside.entry.rfind('/')) + "/lib/helper.js", "2"}};
        check("a nested helper in the folder is covered", may_live(inside, json::object()));
        check("newer files have paths of their own", m.entry == "/u\x01" "3/my/index.js" && m.files.count("/u\x01" "3/lib.js") && m.files.size() == 2 && m.key == "my/index.js");
    }

    Machine m;
    m.start();
    check("no record: a file that is there already is asked about, not run", !m.ran("a.js") && m.asks("a.js") && m.changed == 1);
    m.start();
    check("... at the next start as well", !m.ran("a.js") && m.asks("a.js"));
    check("another version of it can't be answered", !m.l.answer("a.js", "other", true) && !m.l.answer("a.js", "", true) && m.asks("a.js"));
    check("Allow: saved, and it doesn't run yet", m.say("a.js", true) && !m.ran("a.js") && !m.asks("a.js"));
    m.end(); m.start();
    check("the next start: runs, is on, and that is on the disk before the record forgets the answer",
          m.ran("a.js") && m.now["A"] && m.log == (std::vector<std::string>{"run a.js", "settings", "record"}) && m.loaded == 1);
    check("what is off for now isn't remembered", !parse(m.record).plugins["a.js"]["about"][0].contains("off"));
    m.end(); m.start();
    check("then without any question or new switch", m.ran("a.js") && m.log.size() == 1 && m.l.questions().empty());

    // switched off and on in a session
    m.flip("A", false); m.end(); m.start();
    check("off: not loaded, and on the page with what it said", !m.ran("a.js") && m.stub("A")["enabledByDefault"] == true && !m.stub("A").contains("off"));
    m.flip("A", true);
    check("switched on during the session: loaded at once, no question", m.ran("a.js") && m.l.questions().empty() && m.changed == 2);
    m.flip("A", false); m.flip("A", true);
    check("... and only once", std::count(m.log.begin(), m.log.end(), "run a.js") == 1);
    m.end();
    m.files["/u/a.js"] += " ";
    m.start();
    check("... its page says so", m.l.page_note("A").find("have changed since you allowed them") != std::string::npos);
    m.l.set_link("a.js", "https://example.com/a.js");
    check("... where it came from, which stays when it is allowed", m.l.link_of("A") == "https://example.com/a.js" && m.l.live("A") == false && parse(dump(m.l.record)).plugins["a.js"]["link"] == "https://example.com/a.js");
    {
        const std::string now = m.l.items[m.l.by_name.at("A")].files.hash, was = text_of(entry_of(m.l.record, "a.js"), "sha256");
        check("no commit is known for it", m.l.commit_of("A").empty() && !now.empty() && !was.empty() && now != was);
        m.l.set_link("a.js", "https://github.com/alice/a", was, "c1");
        check("a commit of other files isn't this one's", m.l.commit_of("A").empty() && m.l.commit_at("a.js", was) == "c1");
        m.l.set_link("a.js", "https://github.com/alice/a", now, "c2");
        check("... of these it is, beside the one of the files that were allowed", m.l.commit_of("A") == "c2" && m.l.commit_at("a.js", was) == "c1");
        m.l.set_link("a.js", "https://github.com/alice/a", "other", "c3");
        check("... and no others are kept", m.l.commit_at("a.js", now).empty() && parse(dump(m.l.record)).plugins["a.js"]["commits"] == json({{"other", "c3"}, {was, "c1"}}));
        m.l.set_link("a.js", "https://example.com/a.js", was);
        check("... nor one for files whose commit isn't known", !m.l.record.plugins["a.js"].contains("commits"));
        m.l.set_link("a.js", "https://github.com/alice/a", now, "c2");
        Plugin p{"a.js", "/u/a.js", {}, now};
        Record r = m.l.record;
        ran(r, p, json::array());
        check("... it stays when it ran", r.plugins["a.js"]["commits"][now] == "c2");
        for (const char* odd : {"[]", "{\"x\":1}", "\"x\""})
            check((std::string("a commit that Cinder didn't write: ") + odd).c_str(), !parse("{\"plugins\":{\"a.js\":{\"commits\":" + std::string(odd) + "}}}").plugins.contains("a.js"));
        m.l.clear_link("a.js");
        check("... and goes with the address", !m.l.record.plugins["a.js"].contains("commits") && m.l.link_of("A").empty());
        m.l.set_link("a.js", "https://example.com/a.js");
    }
    check("... and which file it is", m.l.item_of("A") == "a.js" && m.l.beside("A").empty() && m.l.item_of("Nobody").empty());
    {
        const std::string shown = m.l.removal_key("A");
        auto copy = m.l;
        copy.by_name["Other"] = copy.by_name.at("A");
        check("a changed sibling list needs another confirmation", !shown.empty() && shown != copy.removal_key("A"));
        copy.by_name.erase("Other");
        const auto original = copy.items.at(copy.by_name.at("A"));
        copy.items.push_back(original);
        copy.items.back().old = copy.by_name.at("A");
        check("a changed file awaiting approval invalidates removal", shown != copy.removal_key("A"));
        copy.items.back().old = Loader::kNone;
        copy.by_name["A"] = copy.items.size() - 1;
        check("same name after reload needs a new confirmation", shown != copy.removal_key("A"));
        copy.items.back().gone = true;
        check("a removed item cannot be confirmed again", copy.removal_key("A").empty());
    }
    check("changed: asked, not run", !m.ran("a.js") && m.asks("a.js") && m.l.questions()[0]["changed"] == true && m.l.questions()[0]["name"] == "A");
    m.flip("A", false); m.flip("A", true);
    check("switched on during the session: asked again, not run", !m.ran("a.js") && m.l.questions()[0]["count"] == 2);
    {
        // The names of a plugin that has changed stand in the question, above what allowing it means.
        Machine t;
        t.files = {{"/u/a.js", "x"}};
        t.defines["a.js"] = {"A\xe2\x80\xa8\xe2\x80\xa8" "B", std::string(500, 'x'), "C\xe2\x80\xae", "D", "E", "F", "G"};
        t.start(); t.say("a.js", true); t.end(); t.start(); t.end();
        t.files["/u/a.js"] = "y";
        t.start();
        const json q = t.l.questions();
        check("a question's names can't push the rest of it away", q.size() == 1 && q[0]["multiple"] == true && q[0]["name"] == "A B, " + std::string(60, 'x') + "..., C, D, E and 2 more");
    }
    check("Keep it off", m.say("a.js", false) && !m.now["A"]);
    m.end(); m.start();
    check("refused: not asked at the next start", !m.asks("a.js") && !m.ran("a.js"));
    m.flip("A", true);
    check("... but when it is switched on", m.asks("a.js") && !m.ran("a.js"));

    // the switch can't be saved
    for (bool linked : {false, true}) {
        m = Machine(); m.start(); m.say("a.js", true); m.end();
        (linked ? m.settings_linked : m.settings_full) = true;
        m.start();
        check("the switch isn't saved: it runs, and the answer stays in the record", m.ran("a.js") && flag_of(parse(m.record).plugins["a.js"], "fresh"));
        m.end();
        m.settings_full = m.settings_linked = false;
        m.start();
        check("... so the next start turns it on again", m.ran("a.js") && m.now["A"] && m.disk["A"] && !flag_of(parse(m.record).plugins["a.js"], "fresh"));
    }
    // answered, but the switch it had could not be turned on
    m = Machine(); m.disk["A"] = false; m.start(); m.say("a.js", true); m.end(); m.start(); m.flip("A", false); m.end();
    m.files["/u/a.js"] += " "; m.start();
    m.flip("A", true); m.settings_full = true;
    check("changed, switched on and allowed while settings.json can't be written", m.say("a.js", true));
    m.settings_full = false; m.start();
    check("... on after the next start all the same", m.ran("a.js") && m.now["A"] && m.disk["A"]);
    // The same, and then the switch can't be saved at the next start either. A later "off" is what counts.
    for (int off : {0, 1, 2}) {   // 0: never switched off, 1: after it ran, 2: right after the answer
        m = Machine(); m.disk["A"] = false; m.start(); m.say("a.js", true); m.end(); m.start(); m.flip("A", false); m.end();
        m.files["/u/a.js"] += " "; m.start();
        m.flip("A", true); m.settings_full = true;
        m.say("a.js", true);
        check("the yes waits in the record", flag_of(parse(m.record).plugins["a.js"], "turnOn"));
        if (off == 2) m.flip("A", false);
        m.start();
        check("it runs, unless it was switched off again", m.ran("a.js") == (off != 2) && m.now["A"] == (off != 2));
        m.settings_full = false;
        m.l.sync("A");
        if (off == 1) m.flip("A", false);
        if (off) m.end();
        m.start();
        check(off ? "switched off after the yes: stays off" : "not switched off: turned on again", m.now["A"] == !off);
        m.end(); m.start();
        check("... and at the start after that", m.now["A"] == !off && m.ran("a.js") == !off && !m.asks("a.js"));
    }
    // a new file has one switch, under its own name: the last click before the restart counts
    for (bool on : {false, true}) {
        m = Machine(); m.start(); m.say("a.js", true); m.flip("a.js", true); m.flip("a.js", false);
        if (on) m.flip("a.js", true);
        m.end(); m.start();
        check(on ? "allowed, off and on again: on" : "allowed, then off: off", m.ran("a.js") && m.now["A"] == on);
        m.end(); m.start();
        check("... and at the start after that", m.ran("a.js") == on && m.now["A"] == on);
    }
    // a plugin that is called like its file: that switch is its own
    for (bool clicked : {false, true}) {
        m = Machine(); m.defines["a.js"] = {"a.js"}; m.start();
        if (clicked) m.flip("a.js", true);
        m.say("a.js", true); m.end(); m.start();
        check("called like its file: on after Allow", m.ran("a.js") && m.now["a.js"]);
        m.end(); m.start();
        check("... and it keeps its settings", m.ran("a.js") && m.now["a.js"] && m.disk["a.js"]);
        m.flip("a.js", false); m.end(); m.start();
        check("... also when it is switched off", !m.ran("a.js") && m.disk.count("a.js") && !m.disk["a.js"]);
    }
    // what is no "off" by the user: a switch that could not be turned on, and Cinder's list
    for (bool linked : {false, true}) {
        m = Machine(); m.start(); m.say("a.js", true); m.end();
        (linked ? m.settings_linked : m.settings_full) = true;
        m.start();
        if (!linked) m.broken["A"] = "";
        m.l.sync("A"); m.l.sync("A");
        check("off, but not by the user: the yes stays", flag_of(parse(m.record).plugins["a.js"], "fresh"));
    }
    // answered, but the answer could not be saved
    m = Machine(); m.start(); m.record_full = true;
    check("the answer can't be saved: says so", !m.say("a.js", true) && !m.asks("a.js"));
    m.record_full = false; m.end(); m.start();
    check("... it doesn't run, and is asked about again", !m.ran("a.js") && m.asks("a.js"));

    // What is translated ahead when a plugin is switched on (js.cpp translate_ahead)
    m = Machine(); m.start(); m.now["a.js"] = true;
    check("not allowed: nothing of it is prepared", !m.l.runs_next("a.js"));
    m = Machine(); m.start(); m.say("a.js", true); m.end(); m.start(); m.flip("A", false); m.end(); m.start();
    check("allowed and off: nothing yet", !m.ran("a.js") && !m.l.runs_next("A"));
    m.now["A"] = true;
    const Plugin* next = m.l.runs_next("A");
    check("switched on: its files are what runs next", next && next->files.count("/u/a.js") && !m.ran("a.js"));
    m.l.sync("A");
    check("... and only once", m.ran("a.js") && !m.l.runs_next("A"));

    // Cinder's list of what this version of Discord broke
    m = Machine(); m.start(); m.say("a.js", true); m.end();
    m.broken["A"] = "Discord changed. "; m.start();
    check("just allowed, but on the list: not a line of it runs", !m.ran("a.js") && m.l.questions().empty());
    check("... its card says why", m.stub("a.js")["off"] == "Off in this version of Discord: Discord changed. It comes back by itself.");
    m.l.sync("a.js"); m.flip("a.js", true);
    check("... also when it is switched on", !m.ran("a.js"));
    m.now.erase("a.js"); m.end(); m.broken.clear(); m.start();
    check("off the list: the answer still counts", m.ran("a.js") && m.now["A"]);
    m.end(); m.files["/u/two.js"] = "x"; m.start(); m.say("two.js", true); m.end(); m.start();
    check("two plugins in one file", m.ran("two.js") && m.now["T1"] && m.now["T2"]);
    // An approval is about the file. Its plugins still have separate switches.
    for (bool restart : {false, true}) {
        Machine t;
        t.files = {{"/u/two.js", "1"}};
        t.start(); t.say("two.js", true); t.l.step();
        t.flip("T2", false);
        if (restart) { t.end(); t.files["/u/two.js"] = "2"; t.start(); }
        else t.change({{"/u/two.js", "2"}});
        check("allow an edit without enabling a disabled sibling", t.say("two.js", true) && t.now["T1"] && !t.now.at("T2"));
        check("the new code runs with just the enabled plugin", t.l.step().ok && t.now["T1"] && !t.now.at("T2"));
        t.end(); t.start();
        check("the sibling is still off after restart", t.ran("two.js") && t.now["T1"] && !t.now.at("T2"));
        t.flip("T2", true);
        check("the user can turn it back on", t.now["T2"] && t.l.page_note("T2").empty());
    }
    {
        Machine t;
        t.files = {{"/u/two.js", "1"}};
        t.start(); t.say("two.js", true); t.l.step();
        t.flip("T1", false); t.flip("T2", false); t.end();
        t.files["/u/two.js"] = "2"; t.start(); t.flip("T2", true);
        t.settings_full = true;
        check("only the chosen switch needs a retry", t.say("two.js", true) && flag_of(parse(t.record).plugins["two.js"], "turnOn"));
        t.settings_full = false; t.start();
        check("retry keeps the other one off", t.ran("two.js") && !t.now.at("T1") && t.now.at("T2") && !parse(t.record).plugins["two.js"].contains("keepOff"));
        t.end(); t.start();
        check("the recovered switches were saved", !t.now.at("T1") && t.now.at("T2"));
    }
    for (int choice : {0, 1, 2}) {   // leave only T1 on, turn T2 on again, or turn the last one off
        Machine t;
        t.files = {{"/u/two.js", "1"}};
        t.start(); t.say("two.js", true); t.l.step(); t.end();
        t.settings_full = true;
        t.flip("T2", false);
        t.change({{"/u/two.js", "2"}});
        check("both switches are still on in the old settings", t.say("two.js", true) && t.disk.at("T1") && t.disk.at("T2") && !t.now.at("T2"));
        check("the update can run while saves fail", t.l.step().ok && !t.now.at("T2"));
        if (choice == 1) t.flip("T2", true);
        if (choice == 2) t.flip("T1", false);
        const bool first = choice != 2, second = choice == 1;
        t.settings_full = false; t.start();
        check("retry writes the latest choice over the old switches", t.ran("two.js") == first && t.now.at("T1") == first && t.now.at("T2") == second
              && t.disk.at("T1") == first && t.disk.at("T2") == second);
        t.end(); t.start();
        check("the latest choice survives another restart", t.ran("two.js") == first && t.now.at("T1") == first && t.now.at("T2") == second);
    }
    {
        Machine t;
        t.own = {"T1"}; t.own_versions = {{"T1", "1.0.0"}};
        t.files = {{"/u/two.js", "definePlugin({ name: \"T1\", version: \"2.0.0\" })"}};
        t.disk = {{"T1", false}};
        t.start();
        check("the first approval can turn on a replacement", t.say("two.js", true) && t.l.step().ok && t.now.at("T1") && t.now.at("T2"));
        t.flip("T2", false);
        t.change({{"/u/two.js", "definePlugin({ name: \"T1\", version: \"2.1.0\" })"}});
        check("updating the replacement leaves the other switch off", t.say("two.js", true) && t.l.step().ok && t.now.at("T1") && !t.now.at("T2"));
        t.end(); t.start();
        check("the replacement and the disabled sibling keep their switches", t.ran("two.js") && t.now.at("T1") && !t.now.at("T2"));
    }
    m.end(); m.broken["T2"] = ""; m.start();
    check("one of them is on the list: none of the file runs, the other files do", !m.ran("two.js") && m.ran("a.js") && m.stub("T1")["off"] == "Off in this version of Discord. It comes back by itself.");
    m.flip("T1", false); m.flip("T1", true);
    check("... also when the other one is switched on", !m.ran("two.js"));
    m = Machine(); m.start(); m.say("a.js", true); m.end(); m.broken["a.js"] = ""; m.start();
    check("on the list under its file's name", !m.ran("a.js"));
    Plugin names;
    names.files = {{"/u/x.js", "a({name:'One', \"name\" : \"Two\", name :\n`Three`, name: four, rename, name"}};
    check("names as they stand in the code", written_names(names) == (std::vector<std::string>{"One", "Two", "Three"}));

    // damage
    for (const char* bad_record : {"", "{", "[]", "null", "{\"plugins\": 3", "{\"plugins\": {\"a.js\": {\"allowed\": true, \"about\": [{\"name\": 7}]}}}"}) {
        m = Machine(); m.start(); m.say("a.js", true); m.end(); m.record = bad_record; m.start();
        check("record damaged: asked", !m.ran("a.js") && m.asks("a.js"));
        if (json::parse(bad_record, nullptr, false).is_discarded()) check("... and it stays as it is", m.record == bad_record);
    }
    m = Machine(); m.start(); m.say("a.js", true); m.end(); m.has_record = false; m.record = "";
    m.start();
    check("record deleted: asked", !m.ran("a.js") && m.asks("a.js"));
    m = Machine(); m.start(); m.say("a.js", true); m.end(); m.dead = true; m.start();
    check("its code fails: tried again at the next start", m.failed == 1 && flag_of(parse(m.record).plugins["a.js"], "fresh"));
    m = Machine(); m.start(); m.say("a.js", true); m.end(); m.listed = false;
    auto files = m.files; m.files.clear(); m.start();
    check("the folder can't be read: no answer is forgotten", parse(m.record).plugins.contains("a.js"));
    m.listed = true; m.files = files; m.start();
    check("... and it runs once it can be read", m.ran("a.js"));
    m.files.clear(); m.start();
    check("an empty folder that was read: forgotten", parse(m.record).plugins.empty());
    m = Machine(); m.ask = false; m.start();
    check("working on Cinder: runs, and leaves no trace", m.ran("a.js") && !m.has_record);

    // ---- a start with every plugin off (core/safe_mode.h)
    m = Machine();
    m.start(); m.say("a.js", true); m.end(); m.start(); m.end();   // allowed, has run, is on
    m.files["/u/b.js"] = "definePlugin({ name: \"B\" })";
    std::string kept = m.record;
    m.safe = true;
    m.start();
    check("plugins off: nothing runs or is asked, and nothing is written", !m.ran("a.js") && !m.asks("b.js") && m.log.empty() && m.record == kept && m.changed == 1);
    check("... a switch and no 'broken by Discord' on the page", !m.stub("A").is_null() && !m.stub("A").contains("off") && !m.stub("b.js").contains("off"));
    m.l.sync("A");
    m.safe = false; m.end(); m.start();
    check("... untouched, it runs again at the next start, and the new one is asked about", m.ran("a.js") && m.asks("b.js"));
    m.end(); m.safe = true; m.start(); m.flip("A", false);
    m.safe = false; m.end(); m.start();
    check("... switched off there, it stays off", !m.ran("a.js") && !m.asks("a.js"));
    // one that crashes Discord in its very first run: the record still says that it is to be run
    m = Machine();
    m.start(); m.say("a.js", true); m.end();
    m.safe = true; m.start();
    json cards = m.l.page(json::array(), json::array());
    check("allowed, not run yet: the page shows it as on", cards.size() == 1 && cards[0]["name"] == "a.js" && cards[0]["enabledByDefault"] == true && cards[0]["fileName"] == true);
    m.flip("a.js", false);
    m.safe = false; m.end(); m.start();
    check("... switched off, it doesn't run at the next start", !m.ran("a.js"));
    m.flip("a.js", true);
    check("... and is asked about when it is switched on", m.asks("a.js"));
    // ---- the list for the page (Loader::page)
    {
        using List = std::vector<std::string>;
        auto entry = [](const std::string& n) {
            json e = json::parse(R"({"description": "d", "authors": [], "options": [], "menus": [], "flux": [], "gateway": []})");
            e["name"] = n;
            return e;
        };
        auto names = [](const json& list, bool user) { List out; for (const json& p : list) if (p["user"] == user) out.push_back(p["name"].get<std::string>()); return out; };
        auto card = [](const json& list, const std::string& n) { for (const json& p : list) if (p["name"] == n) return p; return json::object(); };
        const std::string nul("Quiet\0", 6);
        const json none = json::array(), ours = json::array({entry("Quiet"), entry("Loud")});
        auto fresh = [&] { m = Machine(); m.own = {"Quiet", "Loud"}; m.start(); m.say("a.js", true); m.end(); };
        auto page = [&](const json& now) { return m.l.page(ours, now); };

        check("names: a control character or nothing is none", good_name("Quiet") && good_name("\xc3\x96l") && !good_name("") && !good_name(nul) &&
              !good_name("a\nb") && !good_name("a\x7f") && !good_name("a\xc2\x85"));
        fresh(); m.start();
        json now = json::array({entry("Loud"), entry("A"), entry(nul), entry("A"), entry("Quiet")});
        now[0]["description"] = "changed";
        for (const char* k : {"required", "hidden", "enabledByDefault", "fileName"}) now[1][k] = true;
        now[1]["off"] = "x"; now[1]["user"] = false;
        json list = page(now);
        check("page: Cinder's own first, then new names, each once", names(list, false) == List{"Quiet", "Loud"} && names(list, true) == List{"A"});
        check("... Cinder's own as they were before", card(list, "Loud")["description"] == "d");
        json a = card(list, "A");
        check("... a user plugin isn't required, hidden, on by itself or without a switch", a["required"] == false && a["hidden"] == false &&
              a["enabledByDefault"] == false && !a.contains("off") && !a.contains("fileName") && a["loaded"] == true);
        m.l.host.may_be_off = [](const std::string&) { return true; };
        check("... but off when something is off in this version of Discord", card(page(now), "A")["off"] == "x");
        now = json::array({entry("A")});
        now[0]["privacy"] = json::parse(R"([5, "Kept."])"); now[0]["security"] = json::parse("[7]");
        a = card(page(now), "A");
        check("a note that is no text costs only the note", a["privacy"] == json::parse(R"(["Kept."])") && !a.contains("security"));
        now[0]["options"] = json::parse(R"([{"type": "3"}])");
        check("one that isn't as expected: its file still has a card", names(page(now), true) == List{"A"});
        for (int how : {0, 1, 2}) {
            fresh(); m.start();
            list = page(how == 0 ? json() : how == 1 ? none : json(json::value_t::discarded));
            check("the later list fails or leaves it out: Cinder's own stay, and it has the card that is remembered",
                  names(list, false) == List{"Quiet", "Loud"} && names(list, true) == List{"A"});
        }
        fresh(); m.start();
        list = m.l.page(json(), json::array({entry("Loud"), entry("A")}));
        check("the first list failed: the files that ran tell which is which", names(list, false) == List{"Loud"} && names(list, true) == List{"A"});

        // a file that names no plugin, or stops before it does
        for (int how : {0, 1, 2}) {
            fresh();
            if (how == 2) m.dead = true;
            else m.defines["a.js"] = {};
            if (how == 1) m.cut = {"a.js"};
            m.start(); list = page(none);
            check("no plugin named: a card with the file's name, and on", m.ran("a.js") && names(list, true) == List{"a.js"} && card(list, "a.js")["fileName"] == true && m.now["a.js"]);
            m.end(); m.start();
            check("... runs again while it is on", m.ran("a.js") && names(page(none), true) == List{"a.js"});
            m.flip("a.js", false); m.end(); m.start();
            check("... switched off: not a line of it runs at the next start", !m.ran("a.js") && names(page(none), true) == List{"a.js"} && !m.asks("a.js"));
            m.flip("a.js", true);
            check("... and on again", m.ran("a.js"));
            m.end(); m.dead = false; m.cut.clear(); m.defines["a.js"] = {"A"}; m.start();
            check("... names one later: that is on, and the file's switch is gone", m.ran("a.js") && m.now["A"] && !m.now.count("a.js"));
        }
        fresh(); m.start(); m.end(); m.dead = true; m.start();
        check("one that ran before and now stops: the card it had", names(page(none), true) == List{"A"} && m.now["A"]);
        m.flip("A", false); m.end(); m.start();
        check("... whose switch keeps it from running", !m.ran("a.js"));
        // two plugins in one file, and one of them isn't in the later list
        fresh(); m.defines["a.js"] = {"A", "A2"}; m.start();
        check("every name a file is remembered by has a card", names(page(json::array({entry("A")})), true) == List{"A", "A2"} && m.now["A"] && m.now["A2"]);
        m.flip("A", false); m.flip("A2", false); m.end(); m.start();
        check("... and all of them off keep it from running", !m.ran("a.js"));
        // a plugin of another file that is off
        fresh(); m.files["/u/b.js"] = "x"; m.start(); m.say("b.js", true); m.end(); m.start(); m.flip("B", false); m.end(); m.start();
        list = page(json::array({entry("A"), entry("B"), entry("b.js")}));
        check("a name of a file that is off: the card is that file's", m.ran("a.js") && !m.ran("b.js") && names(list, true) == List{"A", "B"} &&
              card(list, "B")["loaded"] == false && !card(list, "B").contains("description"));
        // everything it is remembered by is somebody else's
        fresh(); m.start();
        list = m.l.page(json::array({entry("A")}), none);
        check("no name left: its file's name, which the log doesn't get", names(list, true) == List{"a.js"} && card(list, "a.js")["loaded"] == false && m.now["a.js"]);
        // names that aren't the file's to take: Cinder's own, one with a NUL, and another file's
        fresh(); m.files["/u/b.js"] = "x"; m.defines["a.js"] = {"Quiet", nul, "b.js"}; m.start();
        list = page(json::array({entry("Quiet"), entry(nul), entry("b.js")}));
        check("names of others: the file has its own card, and turns nothing else on", m.ran("a.js") && !m.ran("b.js") && names(list, true) == List{"b.js", "a.js"} &&
              card(list, "b.js")["loaded"] == false && !m.now.count("Quiet") && !m.now.count("b.js"));
        m.flip("a.js", false); m.end(); m.start();
        check("... whose switch keeps it from running", !m.ran("a.js"));
    }

    // the numbers in the log are the ones of core/user_modules.h, which js.cpp gives the engine
    g_log.clear();
    Disk d;
    d.folder = "/u"; d.keys = {"locked.js", "two.js"};
    d.read = [](const std::string& p, std::string& out) { out = "x"; return p == "/u/two.js"; };
    Machine n;
    n.start();
    n.l.items.clear(); n.l.stubs = json::array(); g_log.clear();
    n.l.load(d, n.loaded, n.failed);
    check("a file that can't be read keeps its number", g_log.size() == 2 && g_log[0].find("user plugin 2 is new") != std::string::npos && g_log[1].find("user plugin 1 can't be read") != std::string::npos);
    check("a plugin that never ran is on the page under its file's name, and says so", n.l.stubs[0]["name"] == "two.js" && n.l.stubs[0]["fileName"] == true);
    m = Machine(); m.start(); m.say("a.js", true); m.end(); m.start(); m.flip("A", false); m.end(); m.start();
    check("... one that ran has its own name", !m.stub("A").is_null() && !m.stub("A").contains("fileName"));

    bool named = false;
    for (const std::string& line : g_log) named = named || line.find("a.js") != std::string::npos || line.find("two") != std::string::npos;
    check("no file's name in the log", !g_log.empty() && !named);

    Question q;
    q.looked(true); q.ask();
    check("asked at the start: the switch that is on is no second reason", !q.looked(true) && q.count == 1);
    check("off and on again: asked again", !q.looked(false) && q.looked(true) && !q.looked(true));

    // ---- what the Plugins page says about a plugin (core/plugin_notes.h), whatever its JavaScript said
    {
        using namespace plugin_notes;
        using List = std::vector<std::string>;
        const json odd = {{"privacy", {5, {{"a", 1}}, nullptr, "Kept.", ""}}, {"security", {{"no", "list"}}}};
        check("notes: what is no text is left out, the rest stays", notes_of(odd, "privacy") == List{"Kept."} && notes_of(odd, "security").empty());
        json many = {{"privacy", json::array()}, {"security", json::array()}};
        for (int i = 0; i < 1000; i++) many["security"].push_back("Checked by Cinder " + std::to_string(i));
        check("notes: five of Cinder's, one less after its own line", plugin_notes::read(many, false).security.size() == 5 && plugin_notes::read(many, true).security.size() == 4);
        many["security"] = json::array({std::string(100000, 'x')});
        check("notes: a long one is cut", plugin_notes::read(many, false).security[0].size() == 143);
        check("a user plugin: the core says it itself, also when the list lacks it", plugin_notes::read(many, true).unchecked && plugin_notes::read(json::object(), true).unchecked);
        const json twice = {{"security", {"Mine.", kUnchecked, kUnchecked}}, {"privacy", json::array()}};
        check("... and only once", plugin_notes::read(twice, true).security == List{"Mine."});
        check("an empty list says that there is nothing to say", plugin_notes::read(twice, true).privacy.empty());
        const json unseen = {{"privacy", {"\xe2\xa0\x80", "\xe2\x80\x8b\n"}}, {"security", {"\xe2\x80\x8b" + std::string(kUnchecked), " Mine.\n"}}};
        check("a note of invisible signs is none, and doesn't hide that the plugin says nothing", plugin_notes::read(unseen, true).privacy == List{kSilent} && plugin_notes::read(unseen, false).privacy.empty());
        check("... nor does one make Cinder's own line another", plugin_notes::read(unseen, true).security == List{"Mine."});
        check("no list, or no text in it, says nothing", plugin_notes::read(json::object(), true).privacy == List{kSilent} &&
              plugin_notes::read(json::parse(R"({"privacy": [5]})"), true).privacy == List{kSilent} && plugin_notes::read(json::parse(R"({"privacy": "x"})"), true).privacy == List{kSilent});
        check("one of Cinder's own gets neither", !plugin_notes::read(json::object(), false).unchecked && plugin_notes::read(json::object(), false).privacy.empty());
        {
            Loader l;
            l.stubs = json::array({{{"name", "Ids"}, {"authors", {"a"}}, {"authorIds", {"100000000000000001"}}}, {{"name", "OddIds"}, {"authors", {"a"}}, {"authorIds", {1}}}});
            const json all = l.page(json::array(), json());
            check("the authors' ids come along, and ids of another type cost only the ids", all.size() == 2 && all[0]["authorIds"][0] == "100000000000000001" && !all[1].contains("authorIds"));
        }
        check("text: a short one stays", short_text("One\ntwo", 300, 4) == "One\ntwo" && short_text("", 300, 4).empty() && short_text("abc\n\n", 3, 1) == "abc");
        check("text: too many lines", short_text("a\n\n\n\n\nb", 300, 4) == "a...");
        check("text: too many characters, never half of one", short_text("\xc3\xb6\xc3\xb6\xc3\xb6", 2, 1) == "\xc3\xb6\xc3\xb6...");
        check("text: no other sign starts a line", short_text("a\xe2\x80\xa8" "b\rc\x0b" "d", 300, 1) == "a b c d");
    }

    {   // the question on Cinder's page
        using Click = Questions::Click;
        Questions q;
        Shown s;
        auto protects = [](const std::string& n) { return std::string(n == "Guard" ? "file names" : ""); };
        const json foo = {{"key", "foo.js"}, {"sha256", "11"}, {"file", "foo.js"}, {"name", "foo.js"}, {"changed", false}, {"count", 1}, {"problem", ""}};
        json bar = {{"key", "bar/index.js"}, {"sha256", "22"}, {"file", "bar"}, {"name", "Bar"}, {"changed", true}, {"count", 1}, {"problem", ""},
                    {"replaces", json::array({{{"name", "Guard"}, {"version", "1.1.0"}, {"ours", "1.0.0"}}, {{"name", "Other"}, {"version", "2.0.0"}, {"ours", "1.0.0"}}})}};
        json soon = foo;
        soon["key"] = "crash.js", soon["name"] = "Crash", soon["problem"] = "soon";
        check("question: something new", q.set(json::array({foo, bar}), protects) && !q.set(json::array({foo, bar}), protects));
        check("question: a yes before it was on the screen", q.answer(1, true, 99999, s) == Click::Soon);
        const auto shown = draw(q, 1000);
        check("question: new and changed", shown.size() == 2 && shown[0].title == "Run foo.js?" && shown[1].title == "Bar has changed" && shown[0].important.empty() && shown[0].can.size() == 4 && !shown[0].trust.empty());
        check("question: what it replaces, and which protection goes", shown.size() == 2 && shown[1].important == std::vector<std::string>{
            "This replaces Cinder's own Guard (1.0.0) with 1.1.0. It protects file names. That protection then comes from this file.", "This replaces Cinder's own Other (1.0.0) with 2.0.0."});
        draw(q, 2000);
        check("question: a yes needs a moment, a no doesn't", q.answer(shown[0].id, true, 2499, s) == Click::Soon && q.answer(shown[0].id, false, 1001, s) == Click::Ok && q.answer(shown[0].id, true, 2500, s) == Click::Ok);
        check("question: the answer is about these files", s.key == "foo.js" && s.hash == "11" && q.answer(77, true, 9999, s) == Click::None);
        check("question: the notice, once", q.news() == "2 items in your plugins folder need review. Decide under Plugins in Cinder's settings. The new code stays off until you allow it." && q.news().empty());
        q.set(json::array({bar}), protects);
        draw(q, 9000);
        check("question: the next one moved up under the click: no yes to it yet", q.answer(shown[1].id, true, 9100, s) == Click::Soon && q.answer(shown[0].id, true, 99999, s) == Click::None);
        bar["sha256"] = "23";
        q.set(json::array({bar}), protects);
        check("question: other files are another question", q.answer(shown[1].id, true, 99999, s) == Click::None && draw(q, 1)[0].id != shown[1].id && q.news() == "Bar has changed. Decide under Plugins in Cinder's settings. The new code stays off until you allow it.");
        json pair = bar;
        pair["name"] = "One, Two", pair["multiple"] = true;
        const Shown both = shown_question(pair, protects);
        check("question: one approval covers the plugins in the file", both.title == "One, Two have changed" &&
              both.intro.size() == 1 && both.intro[0].find("these plugins (bar)") != std::string::npos && shown.size() == 2 && both.important == shown[1].important);
        check("question: refusal also stops earlier code", both.intro.size() == 1 && shown.size() == 2 && shown[1].intro.size() == 1 &&
              both.intro[0].find("also stops any previous version still running") != std::string::npos &&
              shown[1].intro[0].find("also stops any previous version still running") != std::string::npos);
        pair["multiple"] = false, pair["count"] = 2;
        check("question: a comma or a repeat request does not mean several plugins", shown_question(pair, protects).title == "One, Two has changed");
        pair["multiple"] = true, pair["problem"] = "soon";
        check("question: a crash disables the whole file", shown_question(pair, protects).title.rfind("bar (One, Two) is switched off", 0) == 0);
        q.set(json::array({soon}), protects);
        {   // whether it will work here, in the same card
            Questions r;
            std::map<std::string, std::optional<plugin_report::Report>> made;
            auto of = [&](const std::string& key, const std::string& hash) { return plugin_report::words(made[key + hash]); };
            r.set(json::array({foo, bar}), protects);
            auto cards = r.drawn(1000, of);
            check("question: no report yet, and it is asked all the same", cards.size() == 2 && cards[0].report.headline.rfind("Cinder is reading", 0) == 0 && r.answer(cards[0].id, true, 2500, s) == Click::Ok);
            made["foo.js11"] = plugin_report::Report{"stops", {{"module", {"@api/Odd"}, 0, true}}, {}, {}};
            cards = r.drawn(3000, of);
            check("question: the report of these files", cards[0].report.headline == "It can't start here." && cards[0].report.reasons.size() == 1 && cards[1].report.headline.rfind("Cinder is reading", 0) == 0);
            check("question: it came and moved the buttons: no yes before it was there to read, on any card", r.answer(cards[0].id, true, 4499, s) == Click::Soon && r.answer(cards[1].id, true, 4499, s) == Click::Soon &&
                  r.answer(cards[0].id, false, 3001, s) == Click::Ok && r.answer(cards[0].id, true, 4500, s) == Click::Ok);
            r.drawn(4600, of);
            check("question: the same report again changes nothing", r.answer(cards[1].id, true, 4601, s) == Click::Ok);
            for (const char* verdict : plugin_report::kVerdicts) {
                made["foo.js11"] = plugin_report::Report{verdict, {}, {}, {}};
                const Shown card = r.drawn(5000, of)[0];
                check("question: what it could do and whom to trust are there with every verdict", card.can.size() == 4 && !card.trust.empty() && card.title == "Run foo.js?");
            }
            json other = foo;
            other["sha256"] = "12";
            r.set(json::array({other}), protects);
            check("question: other files, another report", r.drawn(9000, of)[0].report.headline.rfind("Cinder is reading", 0) == 0);
        }
        {
            Questions r;
            const json own = {{"key", "x.js"}, {"sha256", "1"}, {"file", "x.js"}, {"ours", {"Ours"}}, {"also", json::array()}};
            r.set(json::array({own, soon}), protects);
            check("question: a crash is said first, and a card still is", r.news().rfind("Crash is switched off", 0) == 0 && r.news().rfind("Cinder already has", 0) == 0 && r.news().empty());
        }
        check("question: a crash is said and not asked", draw(q, 1).empty() && q.news().rfind("Crash is switched off: Discord crashed soon after it started", 0) == 0 && q.news().empty());
    }

    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
