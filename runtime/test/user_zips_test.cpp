// core/zip_read.cpp and core/user_zips.h: a plugin in a zip, and what somebody could put into one.
// sh test/user_zips_test.sh (from runtime).
#include "core/user_zips.h"
#include "zip_fixture.h"
#include <cstdarg>
#include <cstdio>

using namespace userplugins;
void vp_log(const char*, ...) {}
static int bad = 0, all = 0;
static void check(const std::string& what, bool ok, const std::string& got = "") {
    all++;
    if (ok) return;
    bad++;
    printf("FAIL %s\n    got %s\n", what.c_str(), got.c_str());
}

// `definePlugin({ name: "A" }); ` 20 times, and 100,000 times "a": deflated by zlib.
constexpr char kPacked[] = "\x4b\x49\x4d\xcb\xcc\x4b\x0d\xc8\x29\x4d\xcf\xcc\xd3\xa8\x56\xc8\x4b\xcc\x4d\xb5\x52\x50\x72\x54\x52\xa8\xd5\xb4\x56\x48\x19\x95\x1c\x95\x24\x2c\x09\x00";
constexpr char kLongA[] = "\xed\xc1\x31\x01\x00\x00\x00\xc2\xa0\xac\xeb\x5f\xc2\x1a\x1e\x40\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xaf\x06";
using zip_fixture::File;
using zip_fixture::zip;
static File deflated(const std::string& name, const std::string& data, long long size, const std::string& plain) {
    File f{name, data, 8, size};
    f.crc = crc32(plain);
    f.own_crc = true;
    return f;
}
static std::string why(const std::vector<File>& files, size_t max = kMaxBytes) {
    Zip z(zip(files), max);
    std::string out;
    if (z.problem().empty()) z.read(z.index(), out);
    return z.problem();
}
static void refused(const std::string& what, const std::vector<File>& files, const std::string& says) {
    const std::string got = why(files);
    check(what, got.find(says) != std::string::npos, got);
}

struct Folder {   // the user plugins folder
    std::map<std::string, std::string> files, zips;
    std::string record;
    std::vector<std::string> ran;
    std::map<std::string, bool> on;
    std::set<std::string> ours;   // the names of Cinder's own plugins
    Loader l;
    int loaded = 0, failed = 0;
    void start() {
        l = Loader();
        l.own = ours;
        ran.clear();
        loaded = failed = 0;
        l.host.run = [this](const Plugin& p, nlohmann::json& about, std::string&) {
            ran.push_back(p.key);
            about = nlohmann::json::array({{{"name", "A"}}});
            return true;
        };
        l.host.loaded = [](const std::string&) {};
        l.host.blocked = [](const std::string&) { return false; };
        l.host.why = [](const std::string&) { return ""; };
        l.host.on = [this](const std::string& n) { return on.count(n) && on[n]; };
        l.host.saved_on = l.host.on;
        l.host.has_switch = [this](const std::string& n) { return on.count(n) > 0; };
        l.host.set_switch = [this](const std::string& n, bool v) { on[n] = v; return true; };
        l.host.flush = [] { return true; };
        l.host.drop = [this](const std::string& n) { on.erase(n); };
        l.host.write_record = [this](const std::string& s) { record = s; return true; };
        l.host.changed = [] {};
        Disk d;
        d.folder = "/u";
        d.record_exists = !record.empty();
        d.record = record;
        for (const auto& [p, src] : files) if (p.find("/index.") != std::string::npos) d.keys.push_back(p.substr(3));
        d.read = [this](const std::string& p, std::string& out) { auto it = files.find(text_file(p) ? p.substr(0, p.size() - 5) : p); if (it == files.end()) return false; out = it->second; return true; };
        Zips z;
        for (const auto& [name, bytes] : zips) z.add(d, name, true, bytes);
        z.into(d);
        l.load(d, loaded, failed);
    }
    bool yes() { for (const auto& q : l.questions()) return l.answer(q["key"], q["sha256"], true); return false; }
    std::string card(const std::string& name) const { for (const auto& s : l.stubs) if (s["name"] == name) return s.value("off", "no reason"); return "no card"; }
};

int main() {
    {
        const File theme{"theme.json", R"({"name":"Example"})"};
        const auto pack = [&](const std::vector<File>& files) { return Zip(zip(files), 4 << 20, Zip::Kind::Theme); };
        auto t = pack({theme, {"icons/home.png", "icon"}, {"icons/page-settings.png", "page"}, {"sounds/message.mp3", "sound"}});
        std::string text;
        check("read the theme in memory", t.problem().empty() && t.index() == theme.name && t.read(t.index(), text) && text == theme.data);
        check("a theme is not a plugin", !why({theme}).empty());
        check("no scripts in a theme", !pack({theme, {"index.ts", ""}}).problem().empty());
        check("require a manifest", !pack({{"preview.png", ""}}).problem().empty());
        check("no duplicate manifests", !pack({theme, {"THEME.json", ""}}).problem().empty());
        check("theme size limit", !pack({{"theme.json", "", 8, 262145}}).problem().empty());
        check("total size limit", !pack({theme, {"icons/a.png", "", 8, 2097152}, {"icons/b.png", "", 8, 2097152}}).problem().empty());
        std::vector<File> entries{theme};
        for (int i = 0; i < 127; ++i) entries.push_back({"icons/" + std::to_string(i) + ".png", "icon"});
        check("128 distinct entries fit", pack(entries).problem().empty());
        entries.push_back({"preview.png", "preview"});
        check("a 129th distinct entry is over the limit", !pack(entries).problem().empty());
    }
    const std::string packed(kPacked, sizeof kPacked - 1), long_a(kLongA, sizeof kLongA - 1), many(100000, 'a');
    std::string plain;
    for (int i = 0; i < 20; i++) plain += "definePlugin({ name: \"A\" }); ";
    check("CRC-32", crc32("123456789") == 0xcbf43926);

    auto reads = [&](const std::string& what, const std::vector<File>& files, const std::string& index = "index.tsx", const std::string& comment = "") {
        Zip z(zip(files, comment), kMaxBytes);
        std::string main, other, none;
        const bool ok = z.problem().empty() && z.index() == index && z.read(z.index(), main) && z.read("lib/Utils.ts", other) && !z.read("lib/none.ts", none);
        check(what, ok && main == plain && other == "u" && z.problem().empty(), z.problem() + " " + z.index());
    };
    const File u{"lib/utils.ts", "u"};
    auto in = [](std::string folder, File f) { f.name = folder + f.name; return f; };
    const File main_file = deflated("index.tsx", packed, (long long)plain.size(), plain);
    reads("the plugin at the top", {main_file, u});
    reads("not packed, only put in", {{"index.tsx", plain}, u});
    reads("one folder around everything, with its own entry", {{"plugin/", ""}, in("plugin/", main_file), in("plugin/", u)});
    reads("as GitHub makes it: other files, and a comment", {{"plugin-main/", ""}, {"plugin-main/README.md", "x"}, in("plugin-main/", main_file), in("plugin-main/", u)}, "index.tsx", std::string(40, 'c'));
    reads("a download that was packed again", {in("a/plugin-main/", main_file), in("a/plugin-main/", u)});
    reads("what macOS adds", {in("p/", main_file), in("p/", u), {"__MACOSX/p/._index.tsx", "x"}, {"__MACOSX/index.tsx", "x"}, {".DS_Store", "x"}, {"p/._utils.ts", "x"}});
    for (const char* i : {"index.ts", "index.jsx", "index.js"}) { File f = main_file; f.name = i; reads(i, {f, u}, i); }
    reads("a file that no plugin reads is never unpacked", {main_file, u, {"photo.png", "x", 99}, deflated("song.mp3", "broken", 5, "")});

    refused("several plugins", {{"a/index.tsx", ""}, {"b/index.js", ""}}, "several plugins");
    refused("no index file", {{"foo.tsx", ""}}, "no index.tsx");
    refused("nothing in it", {}, "no index.tsx");
    refused("a plugin beside other code isn't guessed", {{"a/index.tsx", ""}, {"b/x.ts", ""}}, "no index.tsx");
    refused("folders without an end", {{"a/a/a/a/a/a/index.tsx", ""}}, "no index.tsx");

    for (const char* n : {"/index.tsx", "../index.tsx", "a/../../index.tsx", "a/..", "a\\index.tsx", "C:/index.tsx", "c:index.tsx", "index.tsx:x", "./index.tsx", "a//index.tsx", "//server/a.ts", "", "/", "a/\n.ts", "../"})
        refused(std::string("the name ") + n, {{"index.tsx", ""}, {n, ""}}, "isn't allowed");
    refused("a name with a NUL", {{std::string("index.tsx\0.png", 14), ""}}, "isn't allowed");
    refused("a name without an end", {{std::string(5000, 'a') + ".ts", ""}}, "isn't allowed");
    refused("a link", {{"index.tsx", ""}, {"x.ts", "/etc/passwd", 0, -1, 0, 0120777}}, "a link");
    refused("the same name twice", {{"index.tsx", "a"}, {"index.tsx", "b"}}, "same name");
    refused("... in other letters", {{"index.tsx", "a"}, {"Index.TSX", "b"}}, "same name");
    refused("a password", {{"index.tsx", "", 0, -1, 0, 0, 1}}, "password");
    refused("a packing that isn't known", {{"index.tsx", "", 14}}, "can't read");

    refused("a wrong checksum", {{"index.tsx", "a", 0, -1, 1, 0, 0, true}}, "damaged");
    refused("not packed, but another size", {{"index.tsx", "aaa", 0, 2}}, "damaged");
    refused("less comes out than it says", {deflated("index.tsx", packed, (long long)plain.size() + 1, plain)}, "damaged");
    refused("more comes out than it says", {deflated("index.tsx", packed, (long long)plain.size() - 1, plain)}, "damaged");
    refused("much more", {deflated("index.tsx", long_a, 10, many)}, "damaged");
    refused("a size that can't be true", {deflated("index.tsx", packed, 60000000, plain)}, "damaged");
    refused("4 GB", {deflated("index.tsx", packed, 0xfffffffe, plain)}, "too big");
    refused("zip64", {deflated("index.tsx", packed, 0xffffffff, plain)}, "too big");
    refused("packed bytes that are cut off", {deflated("index.tsx", packed.substr(0, 20), (long long)plain.size(), plain)}, "damaged");
    refused("another name in front of the data", {{"index.tsx", "a", 0, -1, 0, 0, 0, false, "other.tsx"}}, "damaged");
    {
        // 30 files of 100,000 bytes from 30 times 120: what comes out counts, over all of them
        std::vector<File> files{{"index.tsx", ""}};
        for (int i = 0; i < 30; i++) files.push_back(deflated(std::to_string(i) + ".ts", long_a, (long long)many.size(), many));
        Zip z(zip(files), 1000000);
        int got = 0;
        std::string out;
        for (int i = 0; i < 30; i++) got += z.read(std::to_string(i) + ".ts", out);
        check("a big one in many small parts", got == 10 && z.problem().find("too big") != std::string::npos && out.empty(), std::to_string(got) + z.problem());
    }

    const std::string good = zip({main_file, in("", u)});
    auto opens = [&](const std::string& bytes) {   // whatever it is: an answer, and nothing read outside of it (the sanitizers look)
        Zip z(bytes, 1 << 20);
        std::string a, b;
        if (z.problem().empty()) { z.read(z.index(), a); z.read("lib/utils.ts", b); }
        return z.problem().empty() && a == plain && b == "u";
    };
    check("the whole one", opens(good));
    int through = 0;
    for (size_t n = 0; n < good.size(); n++) through += opens(good.substr(0, n));
    check("cut off anywhere", through == 0, std::to_string(through));
    uint32_t r = 1;
    auto next = [&] { r = r * 1664525u + 1013904223u; return r >> 8; };
    int wrong = 0;
    for (int i = 0; i < 20000; i++) {
        std::string s = good;
        for (uint32_t k = next() % 4 + 1; k; k--) s[next() % s.size()] = (char)next();
        Zip z(s, 1 << 20);
        std::string a;
        if (z.problem().empty() && z.read("index.tsx", a) && a != plain) wrong++;   // (the checksum may be hit by chance, not here)
    }
    check("20,000 damaged ones: refused, or what was in it", wrong == 0, std::to_string(wrong));
    for (const std::string& s : {std::string(), std::string("PK"), std::string(22, '\0'), std::string(100000, 'P'), std::string("PK\5\6", 4) + std::string(18, '\xff')})
        check("no zip at all", Zip(s, 1000).problem().size() > 10);

    // In the folder
    Folder f;
    const std::string src = "import './lib/x'; import 'gif'; definePlugin({ name: \"A\" })";
    f.zips["foo.zip"] = zip({{"p-main/index.tsx", src}, {"p-main/lib/x.ts", "import '../../../bar'; import '/etc/x'"}, {"p-main/gif.js", "g"}, {"p-main/README.md", ""}});
    f.files["/bar.ts"] = "outside";
    f.start();
    check("asked about before anything of it runs", f.ran.empty() && f.l.questions().size() == 1 && f.l.questions()[0]["key"] == "foo/index.tsx");
    check("its files, its library and what it imports beside its folder, as a folder does", f.l.items[0].files.files.size() == 4 && f.l.items[0].files.files.count("/u/foo/gif.js") && f.l.items[0].files.files.count("/u/foo/lib/x.ts") ,
          std::to_string(f.l.items[0].files.files.size()));
    f.yes(); f.start();
    check("allowed: it runs", f.ran == std::vector<std::string>{"foo/index.tsx"} && f.l.questions().empty());
    f.zips["foo.zip"] = zip({{"lib/x.ts", "import '../../../bar'; import '/etc/x'"}, {"gif.js", "g"}, {"index.tsx", src}}, "again");
    f.start();
    check("the same files packed again: not asked again", f.ran.size() == 1 && f.l.questions().empty());
    const std::string kept = f.zips["foo.zip"];
    f.zips["foo.zip"] = "broken"; f.start();
    check("a broken one: nothing runs, its card says why", f.ran.empty() && f.failed == 1 && f.l.questions().empty() && f.card("foo.zip") == "Cinder can't use this zip: it isn't a zip file, or it is damaged.", f.card("foo.zip"));
    f.on["foo.zip"] = true; f.l.sync("foo.zip");
    check("... also when it is switched on", f.ran.empty() && f.l.questions().empty() && !f.l.runs_next("foo.zip"));
    f.on.erase("foo.zip");
    f.zips["foo.zip"] = kept; f.start();
    check("whole again: the answer still counts", f.ran.size() == 1);
    f.zips["foo.zip"] = zip({{"index.tsx", src}, {"lib/x.ts", "x", 0, -1, 1, 0, 0, true}}); f.start();
    check("a damaged file in it: nothing runs", f.ran.empty() && f.card("foo.zip").find("damaged") != std::string::npos, f.card("foo.zip"));
    f.zips["foo.zip"] = zip({{"index.tsx", src + " "}, {"lib/x.ts", ""}}); f.start();
    check("other files: asked again", f.ran.empty() && f.l.questions().size() == 1);

    Folder both;
    both.files["/u/foo/index.tsx"] = src;
    both.zips["Foo.ZIP"] = kept;
    both.start(); both.yes(); both.start();
    check("a folder of the same name wins", both.ran.size() == 1 && both.l.items.size() == 1 && both.l.items[0].files.files.size() == 1);
    check("... and its page says so", both.l.page_note("A") == "There is also Foo.ZIP. Cinder uses the folder and not the zip.", both.l.page_note("A"));
    both.files.clear(); both.zips = {{"foo.zip", zip({{"index.tsx", src}})}}; both.start();
    check("the folder as a zip with the same files: not asked again", both.ran.size() == 1);
    both.zips.clear(); both.zips["my.plugin.zip"] = zip({{"index.js", ""}}); both.start();
    {
        // Text files: the same plugin as a folder and as a zip, with the same checksum, and a changed text is a changed plugin.
        const std::string main = "import words from 'file://data/Words.txt'; import all from \"file://index.tsx\"; import x from 'file://../out.txt';" + src, words = "definePlugin({ name: \"Cats\" })";
        Folder t;
        t.files = {{"/u/foo/index.tsx", main}, {"/u/foo/data/Words.txt", words}, {"/u/foo/other.txt", "o"}, {"/u/out.txt", "out"}};
        t.start(); t.yes(); t.start();
        check("a plugin with a text file", t.ran.size() == 1 && t.l.items[0].files.files.size() == 3 && t.l.items[0].files.files.count("/u/foo/data/Words.txt?text") && t.l.items[0].files.files.at("/u/foo/index.tsx?text") == main);
        check("... whose words define nothing", t.l.items[0].files.replaces.empty() && written_names(t.l.items[0].files) == std::vector<std::string>{"A"});
        t.ours = {"Cats"}; t.start();
        check("... also when Cinder has a plugin of that name", t.ran.size() == 1 && t.l.items[0].loses.empty(), t.l.items[0].loses);
        const std::string hash = t.l.items[0].files.hash;
        t.files["/u/foo/other.txt"] = "changed"; t.start();
        check("a file that it doesn't ask for doesn't matter", t.ran.size() == 1);
        const auto folder = t.files;
        t.files.clear();
        t.zips["foo.zip"] = zip({{"foo/data/", ""}, {"foo/index.tsx", main}, {"foo/data/Words.txt", words}, {"foo/picture.png", "p"}}); t.start();
        check("the same as a zip: not asked again", t.ran.size() == 1 && t.l.items[0].files.hash == hash, t.card("foo.zip"));
        t.zips["foo.zip"] = zip({{"index.tsx", main}, {"data/Words.txt", "other"}}); t.start();
        check("another text: asked again", t.ran.empty() && t.l.questions().size() == 1);
        t.zips["foo.zip"] = zip({{"index.tsx", main}, {"data/Words.txt", "x", 0, -1, 1, 0, 0, true}}); t.start();
        check("a damaged text: nothing runs", t.ran.empty() && t.card("foo.zip").find("damaged") != std::string::npos, t.card("foo.zip"));
        t.zips.clear(); t.files = folder; t.files.erase("/u/foo/data/Words.txt"); t.start();
        check("one that is gone is another plugin", t.ran.empty() && t.l.questions().size() == 1);
        Zip several(zip({{"cat/index.ts", "a"}, {"cat/Words.TXT", "w"}, {"__MACOSX/cat/Words.TXT", ""}}), kMaxBytes, Zip::Kind::Several);
        std::string out;
        check("in a zip with several the list has only code", several.written() == std::vector<std::string>{"cat/index.ts"} && several.other("cat/words.txt") == "cat/Words.TXT" && several.other("cat/index.ts").empty());
        check("... and a text is read when it is asked for as one", !several.read("cat/words.txt", out) && several.read("cat/words.txt?text", out) && out == "w" && several.read("cat/index.ts?text", out) && out == "a");
    }
    check("a dot in its name", both.l.items.size() == 1 && both.l.items[0].files.key == "my.plugin/index.js");
    check("which files are zips", zip_file("a.zip") && zip_file("a.ZIP") && !zip_file(".zip") && !zip_file("a.zip.txt") && !zip_file("zip"));
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
