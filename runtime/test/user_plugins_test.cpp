// core/user_plugins.h: which files a user plugin is made of, and when it may run.
// sh test/user_plugins_test.sh, on Windows test\user_plugins_test.cmd (from runtime).
#include "core/user_plugins.h"
#include <cstdio>
#include <set>

using namespace userplugins;
static int bad = 0, all = 0;
static void check(const char* what, bool pass) {
    all++;
    if (!pass) { bad++; printf("FAIL %s\n", what); }
}

int main() {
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
    check("a circle of imports ends", reads == 4);
    check("a folder's index.js", collect("/p", "two/index.js", read).files.size() == 2);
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

    // ---- the note in settings.json
    check("note: no settings yet", !noted(false, "") && !noted(true, "{}") && !noted(true, "{\"plugins\": {\"Cinder\": {\"welcomeSeen\": \"true\"}}}"));
    check("note: there", noted(true, "{\"plugins\": {\"Cinder\": {\"asksUserPlugins\": true}}}"));
    check("note: settings that can't be read may have it", noted(true, "") && noted(true, "{\"plugins\"") && noted(true, "[]"));

    // ---- whole starts, one after the other, on a made-up disk
    struct Machine {
        std::map<std::string, std::string> files{{"/u/old.js", "old"}};
        std::string record;
        bool has_record = false, note = false, full = false, listed = true, ask = true, dev = false;
        std::vector<std::string> log;   // what was written and what ran, in order
        std::set<std::string> enabled;
        Start start() {
            Disk d;
            d.folder = "/u"; d.listed = listed; d.record_exists = has_record; d.record = record; d.noted = note; d.ask = ask; d.dev = dev;
            for (const auto& [p, src] : files) d.keys.push_back(p.substr(3));
            d.read = [&](const std::string& p, std::string& out) { auto it = files.find(p); if (it == files.end()) return false; out = it->second; return true; };
            d.write_record = [&](const std::string& s) { return write(s); };
            d.write_note = [&] { if (!full) note = true; log.push_back("note"); };
            Start s = begin(d, [&](const std::string& n) { return enabled.count(n) > 0; });
            for (auto& [p, what] : s.plugins)
                if (what == Load::Run) { log.push_back("run " + p.key); ran(s.record, p, nlohmann::json::array({{{"name", p.key}}})); enabled.insert(p.key); }
            if (s.keep) write(dump(s.record));
            return s;
        }
        bool write(const std::string& s) {
            if (full) return false;
            record = s; has_record = true; log.push_back("record");
            return true;
        }
    };
    auto what = [](const Start& s, const char* key) { for (const auto& [p, w] : s.plugins) if (p.key == key) return w; return Load::Blocked; };

    Machine m;
    Start s = m.start();
    check("both missing: the first start, what is there runs", what(s, "old.js") == Load::Run && m.note);
    check("... and the record is written before it runs", m.log == (std::vector<std::string>{"record", "note", "run old.js", "record"}));
    m.files["/u/new.js"] = "new";
    s = m.start();
    check("second start: the old one runs, the new one is asked about", what(s, "old.js") == Load::Run && what(s, "new.js") == Load::Ask);
    m.files["/u/old.js"] = "old, changed";
    s = m.start();
    check("changed between two starts: asked, not run", what(s, "old.js") == Load::Ask);
    s = m.start();
    check("... and at the start after that as well", what(s, "old.js") == Load::Ask);

    // ---- plugin development: a yes also counts for what the file is changed to
    m = Machine(); m.start();
    m.files["/u/old.js"] = "old, changed"; m.files["/u/new.js"] = "new"; m.dev = true;
    s = m.start();
    check("development: changed since the yes: runs", what(s, "old.js") == Load::Run);
    check("... a new one is asked about", what(s, "new.js") == Load::Ask);
    m.files["/u/old.js"] = "old, changed again"; m.enabled.clear();
    check("... one that is off stays off", what(m.start(), "old.js") == Load::Off);
    answer(s.record, "old.js", collect("/u", "old.js", [&](const std::string& p, std::string& out) { out = m.files[p]; return true; }).hash, false);
    m.record = dump(s.record); m.files["/u/old.js"] = "refused, then changed"; m.enabled = {"old.js"};
    check("... and one that was refused is asked about", what(m.start(), "old.js") == Load::Ask);

    m = Machine(); m.start(); m.has_record = false; m.record = "";
    s = m.start();
    check("only the record missing: asks about everything", what(s, "old.js") == Load::Ask);
    s = m.start();
    check("... until there is an answer", what(s, "old.js") == Load::Ask);

    for (const char* broken : {"", "{", "[]", "null", "{\"plugins\": 3"}) {
        m = Machine(); m.start(); m.record = broken;
        s = m.start();
        check("record damaged: asks about everything, and leaves it as it is", what(s, "old.js") == Load::Ask && m.record == broken);
        m.note = false;
        check("... without the note as well", what(m.start(), "old.js") == Load::Ask && m.note);
    }

    m = Machine(); m.full = true;
    s = m.start();
    check("disk full at the first start: nothing runs, with the reason", what(s, "old.js") == Load::Blocked && s.problem == std::string("write") && m.log.empty() && !m.note);
    s = m.start();
    check("... still full: the same", what(s, "old.js") == Load::Blocked);
    m.full = false;
    s = m.start();
    check("... space again: still the first start, nothing is lost", what(s, "old.js") == Load::Run && !*s.problem && m.note);

    m = Machine(); m.start(); m.full = true; m.files["/u/new.js"] = "new";
    s = m.start();
    check("disk full later: what is allowed runs, the new one is asked about", what(s, "old.js") == Load::Run && what(s, "new.js") == Load::Ask && !*s.problem);

    m = Machine(); m.listed = false;
    s = m.start();
    check("the folder can't be read at the first start: nothing runs or is written", what(s, "old.js") == Load::Blocked && s.problem == std::string("read") && !m.has_record && !m.note);
    m = Machine(); m.start(); m.listed = false; m.files.clear();
    m.start();
    check("the folder can't be read later: no answer is forgotten", parse(m.record).plugins.contains("old.js"));

    m = Machine(); m.start();
    Machine gone = m;
    gone.files.clear(); gone.start();
    check("an empty folder that was read: forgotten", parse(gone.record).plugins.empty());
    m = Machine(); m.files.clear(); m.start();
    m.files["/u/new.js"] = "new";
    check("nothing there at the first start: the first plugin is asked about", what(m.start(), "new.js") == Load::Ask);
    m = Machine(); m.ask = false;
    s = m.start();
    check("working on Cinder: runs, and leaves no trace", what(s, "old.js") == Load::Run && !m.has_record && !m.note);

    Question q;
    q.looked(true); q.ask();
    check("asked at the start: the switch that is on is no second reason", !q.looked(true) && q.count == 1);
    check("off and on again: asked again", !q.looked(false) && q.looked(true) && !q.looked(true));

    // the log: never the name of a file
    check("a plugin that hasn't run goes by its file", !strcmp(log_name("alice.js"), "a user plugin") && !strcmp(log_name("alice/index.js"), "a user plugin") &&
          !strcmp(log_name("MessageLogger"), "MessageLogger") && !strcmp(log_name("js"), "js"));

    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
