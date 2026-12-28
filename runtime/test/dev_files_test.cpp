// core/dev_files.h: what development mode writes for the editor of a plugin's author, and what it leaves alone.
// sh test/dev_files_test.sh, on Windows test\dev_files_test.cmd (from runtime). Makes a folder in the temporary folder and deletes it.
#include "core/dev_files.h"
#include "core/user_remove.h"
#include "core/plugin_data.h"
#include "core/user_add.h"
#include "core/user_link.h"
#include <cstdarg>
#include <cstdio>
#include <random>

using namespace dev_files;
void vp_log(const char*, ...) {}
static int bad = 0, all = 0;
static void check(const char* what, bool pass) {
    all++;
    if (!pass) { bad++; printf("FAIL %s\n", what); }
}
static int written = 0;
static bool full = false;
static bool save(const fs::path& p, const std::string& s) {
    written++;
    if (full) return false;
    std::ofstream f(p, std::ios::binary | std::ios::trunc);
    f << s;
    return f.good();
}
static std::string at(const fs::path& p) { std::string s; return read(p, s) ? s : "(none)"; }

int main() {
    std::random_device random;
    const fs::path dir = fs::temp_directory_path() / ("cinder-dev-files-" + std::to_string(random()) + std::to_string(random()));
    std::error_code ec;
    if (!fs::create_directory(dir, ec)) { printf("FAIL no temporary folder\n"); return 1; }
    const fs::path cinder = dir / "Cinder", plugins = cinder / "userplugins", types = cinder / "plugin-types";
    fs::create_directories(plugins / "own", ec);
    fs::create_directories(plugins / "mine", ec);
    fs::create_directories(plugins / "notes", ec);
    save(plugins / "own" / "index.tsx", "x"); save(plugins / "mine" / "index.js", "x"); save(plugins / "notes" / "readme.md", "x"); save(plugins / "one.tsx", "x");
    save(plugins / "mine" / "tsconfig.json", "{}");
    const std::string config = "{\n    // It is for the plugins that are a single file in this folder.\n    \"paths\": {\n        \"@api/*\": [\"../plugin-types/@api/*\"]\n    },\n    \"include\": [\"*.ts\", \"*.tsx\", \"../plugin-types/**/*.d.ts\"]\n}\n";
    std::vector<File> files{{"@api/A.d.ts", "a"}, {"react.d.ts", "r"}, {"cinder/ui.d.ts", "u"}};

    written = 0;
    check("an update: nothing is made that isn't there", write_all(cinder, files, config, save, true) && written == 0 && !fs::exists(types));
    check("the folder is opened: all is written", write_all(cinder, files, config, save, false) && at(types / "@api" / "A.d.ts") == "a" && at(types / "cinder" / "ui.d.ts") == "u");
    check("... beside the plugins, with a tsconfig.json that Cinder knows again", at(plugins / "tsconfig.json") == sign(config) && still_ours(at(plugins / "tsconfig.json")));
    const std::string own = at(plugins / "own" / "tsconfig.json");
    check("a plugin's folder has its own, a folder deeper", still_ours(own) && own.find("\"../../plugin-types/@api/*\"") != std::string::npos && own.find("\"../plugin-types") == std::string::npos);
    check("... with all its files, and its libraries", own.find("\"**/*.ts\", \"**/*.tsx\", \"../../plugin-types/**/*.d.ts\"") != std::string::npos && own.find("\"*\": [\"./*\"]") != std::string::npos);
    check("the user's own one stays", at(plugins / "mine" / "tsconfig.json") == "{}");
    check("a folder that is no plugin gets none", !fs::exists(plugins / "notes" / "tsconfig.json"));
    {
        const nlohmann::json names = json_file(at(types / "files.json"));
        check("what was written is written down", names.size() == 3 && names[0] == "@api/A.d.ts");
    }
    written = 0;
    check("again: nothing to write", write_all(cinder, files, config, save, false) && written == 0);

    save(plugins / "tsconfig.json", at(plugins / "tsconfig.json") + " ");
    fs::remove(plugins / "own" / "tsconfig.json", ec);
    save(types / "extra.d.ts", "mine"); save(dir / "outside.d.ts", "mine");
    save(types / "files.json", "[\"@api/A.d.ts\", \"react.d.ts\", \"cinder/ui.d.ts\", \"../../outside.d.ts\", \"files.json\", 5]");
    files = {{"@api/A.d.ts", "a2"}, {"react.d.ts", "r"}};
    const std::string newer = config + "\n";
    check("an update: the types are renewed", write_all(cinder, files, newer, save, true) && at(types / "@api" / "A.d.ts") == "a2");
    check("... those of a module that is gone go, and only those", !fs::exists(types / "cinder" / "ui.d.ts") && at(types / "extra.d.ts") == "mine" && at(dir / "outside.d.ts") == "mine");
    check("... a tsconfig.json that the user changed stays", at(plugins / "tsconfig.json") == sign(config) + " ");
    check("... one that the user deleted doesn't come back", !fs::exists(plugins / "own" / "tsconfig.json"));
    check("... until the folder is opened the next time", write_all(cinder, files, newer, save, false) && at(plugins / "own" / "tsconfig.json") == sign(for_folder(newer)));
    check("... and one that Cinder wrote is renewed", write_all(cinder, files, config, save, true) && at(plugins / "own" / "tsconfig.json") == sign(for_folder(config)));
    save(plugins / "own" / "tsconfig.json", "// Written by Cinder (0123456789abcdef). If you change this file, Cinder leaves it alone.\n{}");
    check("a line that only looks like Cinder's: the user's", !still_ours(at(plugins / "own" / "tsconfig.json")) && !still_ours("") && !still_ours("{}\n"));
    for (const char* n : {"../x.d.ts", "/x.d.ts", "a/../../x.d.ts", "x.ts", "C:x.d.ts", "a\\x.d.ts", ".d.ts", ""}) check("no name of a types file", !types_name(n));
    check("a name of one", types_name("@vencord/discord-types/index.d.ts"));

    check("a new plugin", new_plugin(cinder, "name: \"NEW_PLUGIN\"", config, save) == "MyPlugin" && at(plugins / "MyPlugin" / "index.tsx") == "name: \"MyPlugin\"" && still_ours(at(plugins / "MyPlugin" / "tsconfig.json")));
    save(plugins / "MyPlugin2.zip", "z");
    check("... another one: a name that is free", new_plugin(cinder, "NEW_PLUGIN", config, save) == "MyPlugin3" && at(plugins / "MyPlugin" / "index.tsx") == "name: \"MyPlugin\"");
    full = true;
    check("the disk is full: said", new_plugin(cinder, "x", config, save).empty() && !write_all(cinder, {{"new.d.ts", "n"}}, config, save, false));
    full = false;
    check("no folder of Cinder's: nothing", !write_all({}, files, config, save, false) && new_plugin({}, "x", config, save).empty());
    {
        const fs::path other = dir / "Other";
        fs::create_directories(other / "userplugins", ec); fs::create_directories(dir / "elsewhere", ec);
        fs::create_directory_symlink(dir / "elsewhere", other / "plugin-types", ec);
        if (!ec) check("plugin-types is a link to somewhere else: left alone", !write_all(other, files, config, save, false) && fs::is_empty(dir / "elsewhere", ec));
        ec.clear();
        save(dir / "elsewhere" / "index.tsx", "x");
        fs::create_directory_symlink(dir / "elsewhere", plugins / "linked", ec);
        if (!ec) check("... and so is a plugin's folder that is one", write_all(cinder, files, config, save, false) && !fs::exists(dir / "elsewhere" / "tsconfig.json"));
    }

    // "Remove" on a plugin's page: out of the plugins folder, and nothing is lost.
    {
        using user_remove::move_away;
        const fs::path me = dir / "Remove", from = me / "userplugins", to = me / "userplugins-removed";
        fs::create_directories(from / "foo" / "ui", ec);
        save(from / "foo" / "index.tsx", "1"); save(from / "foo" / "ui" / "a.ts", "a"); save(from / "one.js", "one"); save(from / "stays.js", "s"); save(me / "settings.json", "{}");
        check("a folder moves with all that is in it", move_away(me, "foo") && !fs::exists(from / "foo") && at(to / "foo" / "ui" / "a.ts") == "a");
        fs::create_directory(from / "foo", ec);
        save(from / "foo" / "index.tsx", "2");
        check("the next one of that name gets a number", move_away(me, "foo") && at(to / "foo" / "index.tsx") == "1" && at(to / "foo (2)" / "index.tsx") == "2");
        check("a file", move_away(me, "one.js") && at(to / "one.js") == "one");
        save(from / "one.js", "again");
        check("... whose number is before its ending", move_away(me, "one.js") && at(to / "one.js") == "one" && at(to / "one (2).js") == "again");
        bool none = true;
        for (const char* odd : {"", ".", "..", "../settings.json", "..\\settings.json", "foo/index.tsx", "C:x", "missing.js"}) none = none && !move_away(me, odd);
        check("nothing but what is directly in the folder", none && at(me / "settings.json") == "{}" && at(from / "stays.js") == "s");
        check("no folder of Cinder's: nothing", !move_away(fs::path(), "stays.js"));
        fs::create_directory(dir / "linked", ec);
        save(dir / "linked" / "index.js", "l");
        fs::create_directory_symlink(dir / "linked", from / "link", ec);
        if (!ec) check("a link goes, not what it leads to", move_away(me, "link") && !fs::exists(from / "link") && at(dir / "linked" / "index.js") == "l");
    }

    // "Add Plugin": into the folder, and nothing that was there is lost.
    {
        const fs::path me = dir / "Add", in = me / "userplugins", away = me / "userplugins-removed";
        auto add = [&](const char* name, const std::string& bytes) { return user_add::add(me, name, bytes, save); };
        auto files = [&](const fs::path& p) { int n = 0; std::error_code e; for (auto i = fs::directory_iterator(p, e); !e && i != fs::directory_iterator(); i.increment(e)) n++; return n; };
        const user_add::Added first = add("one.tsx", "1");
        check("a file is in the folder", first.ok && !first.replaced && first.text.empty() && at(in / "one.tsx") == "1" && files(away) == 0);
        std::string current = "kept";
        check("too large for this review leaves the last snapshot untouched",
              !user_add::read_current(in / "one.tsx", 0, current) && current == "kept");
        check("a missing file or directory cannot be the old copy",
              !user_add::read_current(in / "absent.ts", 1, current) && !user_add::read_current(in, 1, current));
        check("exactly the review limit is accepted", user_add::read_current(in / "one.tsx", 1, current) && current == "1");
        const user_add::Added same = add("one.tsx", "1");
        check("the same again: says that it is there", same.ok && !same.replaced && same.text.find("already") != std::string::npos && files(away) == 0);
        const std::string one = "1", two = "2";
        check("Add never replaces an existing file", !add("one.tsx", two).ok && at(in / "one.tsx") == one && files(away) == 0);
        check("an outdated preview cannot replace it", !user_add::add(me, "one.tsx", "3", save, &two).ok && at(in / "one.tsx") == one);
        const user_add::Added next = user_add::add(me, "one.tsx", two, save, &one);
        check("another version: the one before is kept", next.ok && next.replaced && at(in / "one.tsx") == "2" && at(away / "one.tsx") == "1" && files(away) == 1);
        full = true;
        const user_add::Added none = user_add::add(me, "one.tsx", "3", save, &two);
        full = false;
        check("a full disk changes nothing", !none.ok && none.text.find("disk") != std::string::npos && at(in / "one.tsx") == "2" && files(away) == 1);
        bool refused = true;
        for (const char* odd : {"", "a", "a.exe", "a.dll", ".js", "Demo.JS", "Demo.d.ts", "index.tsx", "../a.js", "b\\a.js", "C:a.js", "a\x01.js", "a?.js"}) refused = refused && !add(odd, "x").ok && !add(odd, "x").text.empty();
        check("what is no plugin is refused, with a reason", refused && files(in) == 1 && !add("empty.js", "").ok);
        check("index.zip reaches the archive reader", add("index.zip", "no zip").text.find("can't use this zip") != std::string::npos);
        check("a zip that Cinder can't use", !add("bad.zip", "no zip").ok && add("bad.zip", "no zip").text.find("can't use this zip") != std::string::npos && files(in) == 1);
        save(away / "one.tsx.adding", "kept");
        fs::create_directory(away / ".adding-0", ec);
        save(away / ".adding-0" / "incoming", "also kept");
        const auto late = user_add::add(me, "one.tsx", "3", [&](const fs::path& staged, const std::string& data) {
            return save(staged, data) && save(in / "one.tsx", "edited");
        }, &two);
        check("a change during save stays in place", !late.ok && at(in / "one.tsx") == "edited");
        const std::string edited = "edited";
        full = true;
        const auto blocked = user_add::add(me, "one.tsx", "3", save, &edited);
        full = false;
        check("a failed save leaves earlier files alone", !blocked.ok && files(away) == 3 && at(away / "one.tsx.adding") == "kept");
        check("a new attempt uses its own staging folder", user_add::add(me, "one.tsx", "3", save, &edited).ok &&
              files(away) == 4 && at(away / ".adding-0" / "incoming") == "also kept" && at(away / "one.tsx.adding") == "kept");
        fs::create_directory(in / "dir.js", ec);
        check("a folder in its place stays", !add("dir.js", "x").ok && fs::is_directory(in / "dir.js"));
    }

    // The files a plugin keeps for itself.
    {
        const dev_files::Write put = save;
        using namespace plugin_data;
        const fs::path cinder = dir / "Data", own = folder(cinder, "Pet");
        std::string got;
        check("a plugin's own folder", own == cinder / "plugin-data" / "Pet" && folder(cinder, "Pet.js") == cinder / "plugin-data" / "Pet.js");
        check("... and never another", folder(cinder, "").empty() && folder(cinder, "..").empty() && folder(cinder, "a/b").empty() && folder(cinder, "a\\b").empty() && folder(cinder, "C:").empty() && folder({}, "Pet").empty());
        check("nothing there yet", list(own).empty() && !plugin_data::read(own, "a.json", got) && !remove(own, "a.json"));
        check("a file comes back", plugin_data::write(own, "a.json", std::string("1\0" "2", 3), put).empty() && plugin_data::read(own, "a.json", got) && got == std::string("1\0" "2", 3));
        bool refused = true;
        for (const char* odd : {"", ".", "..", "../a", "a/b", "a\\b", "C:a", ".a", "a.", " a", "a ", "nul", "NUL.txt", "com1.json", "a\nb", "a:b", "\xc3\xa4", "a*"})
            refused = refused && !good_name(odd) && !plugin_data::write(own, odd, "x", put).empty();
        check("a name is never a path", refused && good_name("My notes (2).json") && good_name("common.txt") && good_name("nullable.txt"));
        check("... nor something else with that name", [&] { fs::create_directories(own / "folder"); return !plugin_data::write(own, "folder", "x", put).empty() && !remove(own, "folder") && list(own).size() == 1; }());
        check("10 MB for a file", plugin_data::write(own, "big", std::string(kFile, 'x'), put).empty() && !plugin_data::write(own, "big", std::string(kFile + 1, 'x'), put).empty());
        bool fit = true;
        for (const char* n : {"b2", "b3", "b4"}) fit = fit && plugin_data::write(own, n, std::string(kFile, 'x'), put).empty();
        check("50 MB for all of them", fit && !plugin_data::write(own, "b5", std::string(kFile, 'x'), put).empty() && plugin_data::write(own, "b4", std::string(kFile, 'y'), put).empty());
        const bool same = plain(own / "BIG");
        check("a change of case counts as a new file only on a case-sensitive volume",
              plugin_data::write(own, "BIG", std::string(kFile, 'y'), put).empty() == same);
        check("removed", remove(own, "big") && !remove(own, "big") && list(own).size() == 4);
    }

    // "Add from a Link": which addresses, and what comes back.
    {
        using namespace user_link;
        {
            Pending pending;
            Got original;
            original.name = "review.ts";
            original.bytes = "first";
            original.files["review.ts"] = original.bytes;
            Got next = original;
            next.bytes = "second";
            next.previous = "first";
            check("review moves the exact preview once", !pending.begin(0, original) &&
                  pending.begin(1, original) && original.bytes.empty() && !pending.begin(2, next));
            check("an old answer cannot take or cancel a newer preview",
                  pending.answer(0, true).bytes.empty() && pending.answer(2, false).bytes.empty());
            const Got saved = pending.answer(1, true);
            check("Save releases preview text and keeps only the exact file", saved.bytes == "first" &&
                  saved.files.empty() && pending.answer(1, true).bytes.empty());
            check("Cancel discards the update", pending.begin(2, next) && pending.answer(2, false).bytes.empty() &&
                  pending.answer(2, true).bytes.empty());
            next.bytes = next.previous = "same";
            check("unchanged files cannot be confirmed", !pending.begin(3, next));
            next.bytes = "different";
            next.problem = "incomplete";
            check("an incomplete download cannot be confirmed", !pending.begin(4, next));
            next.problem.clear();
            check("retry with a valid update", pending.begin(5, next));
            const Got update = pending.answer(5, true);
            check("the right previous version travels with the answer", update.bytes == "different" && update.previous == "same");
        }
        check("an address", bad_address("https://example.com/a.tsx").empty() && bad_address("HTTPS://example.com:8443/x/a%20b.js?raw=1#x").empty());
        bool refused = true;
        for (const char* odd : {"", "http://example.com/a.js", "file:///C:/a.js", "example.com/a.js", "https://", "https:///a.js", "https://you:word@example.com/a.js", "https://example.com/a b.js", "https://example.com/a\n.js", "https://example.com\\a.js", "https://ex\xc3\xa4mple.com/a.js", "javascript:alert(1)"})
            refused = refused && !bad_address(odd).empty();
        check("... and none that isn't https or is odd", refused && !bad_address("https://example.com/" + std::string(3000, 'a')).empty());
        check("its server", host_of("https://example.com:8443/x/a.js") == "example.com:8443" && host_of("https://example.com?a/b") == "example.com");
        check("the file's name", file_name("https://example.com/x/my%20plugin.tsx?x=/b.js#/c.js") == "my plugin.tsx" && file_name("https://example.com/a.ZIP") == "a.ZIP");
        check("... or none", file_name("https://example.com/").empty() && file_name("https://example.com").empty() && file_name("https://example.com/a.exe").empty() && file_name("https://a.js").empty() && file_name("https://example.com/%zz.js").empty() && file_name("https://example.com/%ff.js").empty());
        check("only names the loader can discover", file_name("https://example.com/Demo.JS").empty() &&
              file_name("https://example.com/Demo.d.ts").empty() && file_name("https://example.com/index.zip") == "index.zip");
        check("... never a path", !user_add::add(dir / "Add", file_name("https://example.com/..%2Fa.js"), "x", save).ok);
        FetchResult r;
        r.status = 200;
        r.body = "export default 1;";
        const std::string url = "https://example.com/a.ts";
        const Got ok = take(url, "a.ts", r);
        check("a file", ok.problem.empty() && ok.bytes == r.body && ok.files.size() == 1 && ok.files.at("a.ts") == r.body && ok.key() == "a.ts");
        auto why = [&](int status, std::string body, const char* error = "", const char* name = "a.ts") { FetchResult f; f.status = status; f.body = std::move(body); f.error = error; const Got g = take(url, name, f); return g.bytes.empty() && g.files.empty() ? g.problem : "TAKEN"; };
        check("nothing there", why(404, "no").find("404") != std::string::npos && why(0, "", "request failed (5)").find("didn't work") != std::string::npos && why(200, "").find("empty") != std::string::npos);
        check("a redirect that wasn't followed", why(302, "").find("https") != std::string::npos);
        check("more than 5 MB", why(0, "", "response too large").find("5 MB") != std::string::npos && why(200, std::string(kMost + 1, 'a')).find("5 MB") != std::string::npos);
        check("a web page instead of the file", why(200, "\xef\xbb\xbf\n<!DOCTYPE HTML><html>").find("Raw") != std::string::npos && why(200, "<HTML>").find("web page") != std::string::npos);
        check("a zip that is none", why(200, "PK", "", "a.zip").find("can't use this zip") != std::string::npos);
        std::string many;
        for (int i = 0; i < 450; i++) many += "line " + std::to_string(i) + "\n";
        check("a long file is shown in parts", part(many, 0).more && part(many, 200).text.compare(0, 9, "line 200\n") == 0 && part(many, 200).more && !part(many, 400).more && part(many, 0).lines == 451);
        check("nothing hides in it", part("a\xe2\x80\xae" "b\n\tif (x)\r\n" + std::string(401, 'x'), 0).text == "ab\n    if (x)\n" + std::string(kLineLength, 'x') + "\nx\n");
        const std::string long_line(kLines * kLineLength, 'x');
        const auto start = part(long_line + "last", 0), end = part(long_line + "last", kLines);
        check("a long line continues on the next page", start.more && start.lines == kLines + 1 && end.text == "last\n" && !end.more);
    }

    fs::remove_all(dir, ec);   // the folder made above
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
