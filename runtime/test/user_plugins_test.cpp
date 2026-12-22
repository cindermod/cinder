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
    Record r = parse(false, "");
    check("the first start: what is there runs", r.first && decide(r, one, on) == Load::Run);
    ran(r, one, about("One"));
    r = parse(true, dump(r));
    check("saved and read again", !r.first && names_of(r.plugins["one.js"]) == std::vector<std::string>{"One"});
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

    for (const char* broken : {"", "{", "[]", "{\"plugins\": 3}", "null"}) {
        r = parse(true, broken);
        check("a damaged file allows nothing", !r.first && decide(r, one, on) == Load::Ask);
    }
    r = parse(true, "{\"plugins\": {\"one.js\": 7, \"two/index.js\": {\"sha256\": 1, \"allowed\": \"yes\", \"about\": [3, {}]}}}");
    check("damaged entries allow nothing", decide(r, one, on) == Load::Ask && decide(r, two, on) == Load::Ask);
    Plugin none = one;
    none.hash.clear();
    r.plugins["one.js"] = {{"sha256", ""}, {"allowed", true}};
    check("no hash is never the same", decide(r, none, on) == Load::Ask);

    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
