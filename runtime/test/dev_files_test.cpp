// core/dev_files.h: what development mode writes for the editor of a plugin's author, and what it leaves alone.
// sh test/dev_files_test.sh, on Windows test\dev_files_test.cmd (from runtime). Makes a folder in the temporary folder and deletes it.
#include "core/dev_files.h"
#include "core/starter_click.h"
#include "core/user_remove.h"
#include "core/plugin_data.h"
#include "core/user_add.h"
#include "core/user_folder.h"
#include "core/user_link.h"
#include <cstdarg>
#include <cstdio>
#include <random>
#ifndef _WIN32
#include <unistd.h>
#endif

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
    {
        StarterClick action;
        auto first = action.begin(0);
        auto worker = first;
        check("one pending starter", first && !action.failed(first) && !action.begin(600));
        worker->store(true);
        worker.reset();
        check("a quick worker completed", !action.failed(first));
        first.reset();
        auto second = action.begin(700);
        check("a failed thread allows a retry", second && action.failed(second));
        second.reset();
        auto retry = action.begin(700);
        check("retry started", !!retry);
        retry->store(true);
        retry.reset();
        check("ignore the second click after a quick save", !action.begin(701) && !action.begin(1199));
        check("a separate click can start a new project", !!action.begin(1200));
    }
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
    // The switch and the settings reload can report the same change.
    EditorMode mode;
    check("no setup while off", !mode.prepare(false) && written == 0 && !fs::exists(types));
    check("one setup on enable", mode.prepare(true) && !mode.prepare(true));
    check("disabling leaves the files alone", !mode.prepare(false));
    check("a later enable can retry", mode.prepare(true));
    check("turning on Development mode writes editor files", write_all(cinder, files, config, save, false) && at(types / "@api" / "A.d.ts") == "a" && at(types / "cinder" / "ui.d.ts") == "u");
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
    {
        const auto first = dir / "existing-types";
        const auto supplied = first / "plugin-types";
        fs::create_directories(supplied, ec);
        save(supplied / "react.d.ts", "my declarations");
        check("first enable leaves an author's same-name definition alone",
              write_all(first, files, config, save, false) && at(supplied / "react.d.ts") == "my declarations");
        const auto names = json_file(at(supplied / "files.json"));
        check("author definitions stay out of the inventory", names.size() == 2 &&
              std::find(names.begin(), names.end(), "react.d.ts") == names.end());
        auto changed = files;
        changed[0].text = "new";
        changed[1].text = "changed";
        check("later refresh updates only Cinder's definitions", write_all(first, changed, config, save, true) &&
              at(supplied / "react.d.ts") == "my declarations" && at(supplied / "@api" / "A.d.ts") == "new");
        check("another enable still leaves the owner's file alone", write_all(first, files, config, save, false) &&
              at(supplied / "react.d.ts") == "my declarations");
    }
    {
        const auto first = dir / "enabled-before-update";
        const auto root = first / "userplugins" / "tsconfig.json";
        check("already enabled without prior setup: root config and types", write_all(first, files, config, save, true) &&
              at(root) == sign(config) && at(first / "plugin-types" / "react.d.ts") == "r");
        const auto older = dir / "created-plugin-first";
        fs::create_directory(older, ec);
        check("existing definitions without a root config", supply_types(older, files, save) &&
              write_all(older, files, config, save, true) && at(older / "userplugins" / "tsconfig.json") == sign(config));
        save(root, "{\"compilerOptions\":{}}");
        check("an author's root config survives re-enabling", write_all(first, files, config, save, false) &&
              at(root) == "{\"compilerOptions\":{}}");
    }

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
    check("... until Development mode is turned on again", write_all(cinder, files, newer, save, false) && at(plugins / "own" / "tsconfig.json") == sign(for_folder(newer)));
    check("... and one that Cinder wrote is renewed", write_all(cinder, files, config, save, true) && at(plugins / "own" / "tsconfig.json") == sign(for_folder(config)));
    save(plugins / "own" / "tsconfig.json", "// Written by Cinder (0123456789abcdef). If you change this file, Cinder leaves it alone.\n{}");
    check("a line that only looks like Cinder's: the user's", !still_ours(at(plugins / "own" / "tsconfig.json")) && !still_ours("") && !still_ours("{}\n"));
    for (const char* n : {"../x.d.ts", "/x.d.ts", "a/../../x.d.ts", "x.ts", "C:x.d.ts", "a\\x.d.ts", ".d.ts", ""}) check("no name of a types file", !types_name(n));
    check("a name of one", types_name("@vencord/discord-types/index.d.ts"));

    {
        const auto first = dir / "FirstUse";
        fs::create_directory(first, ec);
        check("New Plugin supplies missing types before opening the folder", supply_types(first, files, save) &&
              at(first / "plugin-types" / "@api" / "A.d.ts") == files[0].text && !fs::exists(first / "userplugins"));
        const auto inventory = first / "plugin-types" / "files.json";
        check("a later refresh knows which definitions were supplied", json_file(at(inventory)).size() == files.size());
        auto changed = files;
        changed[0].text = "different";
        written = 0;
        check("New Plugin leaves existing definitions alone", supply_types(first, changed, save) && written == 0);
        changed.push_back({"new.d.ts", "new"});
        check("adding a definition preserves the earlier inventory", supply_types(first, changed, save) &&
              json_file(at(inventory)).size() == files.size() + 1 && at(first / "plugin-types" / "@api" / "A.d.ts") == files[0].text);
        bool tried_index = false;
        const auto result = new_plugin(first, "x", config, [&](const fs::path& p, const std::string&) {
            if (p.filename() == "index.tsx") tried_index = true;
            return false;
        });
        check("no source if the editor configuration could not be written", result.empty() && !tried_index);
        check("retry leaves the incomplete folder alone", new_plugin(first, "x", config, save) == "MyPlugin2" &&
              !fs::exists(first / "userplugins" / "MyPlugin" / "index.tsx"));
    }
    check("a new plugin", new_plugin(cinder, "name: \"NEW_PLUGIN\"", config, save) == "MyPlugin" && at(plugins / "MyPlugin" / "index.tsx") == "name: \"MyPlugin\"" && still_ours(at(plugins / "MyPlugin" / "tsconfig.json")));
    save(plugins / "MyPlugin2.zip", "z");
    check("... another one: a name that is free", new_plugin(cinder, "NEW_PLUGIN", config, save) == "MyPlugin3" && at(plugins / "MyPlugin" / "index.tsx") == "name: \"MyPlugin\"");
    std::vector<dev_files::File> with = files;
    with.push_back({"native/core/plugins.h", "// h"});
    check("C++ of no plugin: no files for it", write_all(cinder, with, config, save, false) && at(types / "native" / "core" / "plugins.h") == "// h" && !fs::exists(plugins / ".vscode"));
    const auto nested = dir / "Nested";
    fs::create_directories(nested / "node_modules", ec);
    fs::create_directories(nested / ".cache", ec);
    save(nested / "node_modules" / "hidden.cpp", "a");
    save(nested / ".cache" / "hidden.cc", "a");
    check("editor setup skips dependencies and hidden folders", !has_cpp(nested));
    fs::create_directories(nested / "src", ec);
    save(nested / "src" / "Helpers.CXX", "a");
    check("editor setup finds nested C++ with uppercase extensions", has_cpp(nested));
    {
        const auto first = dir / "AddedLater";
        const auto project = first / "userplugins" / "Example";
        const auto configFile = project / ".vscode" / "c_cpp_properties.json";
        fs::create_directories(project, ec);
        save(project / "index.ts", "x");
        const std::vector<File> headers{{"native/core/plugins.h", "// h"}, {"native/json.hpp", "// j"}};
        check("no native files yet", supply_cpp(first, headers, save, {}) && !fs::exists(configFile));
        save(project / "native.cpp", "x");
        const auto vc = first / "Example Tools" / "VC";
#ifdef _WIN32
        const auto tool = vc / "Auxiliary" / "Build" / "vcvars64.bat";
        const auto exe = vc / "Tools" / "MSVC" / "14.1" / "bin" / "Hostx64" / "x64" / "cl.exe";
        fs::create_directories(tool.parent_path(), ec);
        save(tool.parent_path() / "Microsoft.VCToolsVersion.default.txt", "14.1\n");
#else
        const auto tool = vc / "bin" / "c++", exe = tool;
#endif
        check("no compiler path if the compiler cannot be found", editor_compiler(tool).empty());
        fs::create_directories(exe.parent_path(), ec);
        save(exe, "path only");
        const auto compiler = editor_compiler(tool);
        check("the editor gets the compiler path", compiler == exe);
        check("adding native.cpp supplies missing headers and flags", supply_cpp(first, headers, save, compiler) &&
              at(first / "plugin-types/native/core/plugins.h") == "// h" && at(first / "plugin-types/native/json.hpp") == "// j" &&
              at(project / "compile_flags.txt").find("-std=c++20") != std::string::npos);
        const auto file = exe.generic_u8string();
        for (const auto& p : {project, project.parent_path()}) {
            const auto body = json_file(at(p / ".vscode" / "c_cpp_properties.json"), true);
            check("both workspaces point to the compiler", body.is_object() && body.contains("configurations") &&
                  body.at("configurations").at(0).value("compilerPath", "") == std::string(file.begin(), file.end()));
        }
        written = 0;
        check("renewing before the compiler check leaves the path in place",
              put_cpp(project, "../../", save, true) && put_cpp(project.parent_path(), "../", save, true) &&
              supply_cpp(first, headers, save, compiler) && written == 0);
        save(configFile, "{}");
        save(project / "compile_flags.txt", "-Wall");
        save(first / "plugin-types/native/core/plugins.h", "// local");
        written = 0;
        check("another scan leaves the author's edits alone", supply_cpp(first, headers, save, compiler) &&
              written == 0 && at(configFile) == "{}" && at(project / "compile_flags.txt") == "-Wall" &&
              at(first / "plugin-types/native/core/plugins.h") == "// local");
    }
    save(plugins / "own" / "native.cpp", "x");
    check("a plugin with C++: the editor finds Cinder's headers from both folders", write_all(cinder, with, config, save, false) &&
        at(plugins / "own" / ".vscode" / "c_cpp_properties.json").find("/../../plugin-types/native\"") != std::string::npos && still_ours(at(plugins / ".vscode" / "c_cpp_properties.json")) &&
        at(plugins / "own" / "compile_flags.txt").find("-I../../plugin-types/native\n") != std::string::npos && at(plugins / "compile_flags.txt").find("-I../plugin-types/native\n") != std::string::npos &&
        !fs::exists(plugins / "mine" / "compile_flags.txt"));
    save(plugins / "own" / "compile_flags.txt", "-Wall\n"); save(plugins / "own" / ".vscode" / "c_cpp_properties.json", "{}");
    check("... and the user's own stay", write_all(cinder, with, config, save, false) && at(plugins / "own" / "compile_flags.txt") == "-Wall\n" && at(plugins / "own" / ".vscode" / "c_cpp_properties.json") == "{}");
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
        int requests = 0;
        auto unavailable = [&] { ++requests; return false; };
        check("a native approval failure keeps the folder", !move_away(me, "foo", nullptr, unavailable) &&
              requests == 1 && fs::exists(from / "foo"));
        for (const char* name : {"only.js", "only.zip"}) {
            save(from / name, "data");
            check("standalone files need no native approval record", move_away(me, name, nullptr, unavailable) && requests == 1);
        }
        fs::create_directory(from / "busy", ec);
        bool revoked = false;
        const bool moved = move_away(me, "busy", nullptr, [&] {
            revoked = true;
            fs::rename(from / "busy", from / "renamed", ec);
            return true;
        });
        check("a move can fail after approval is cleared", revoked && !moved && fs::exists(from / "renamed"));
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

    // Reading a plugin's files. A text can be anything, so no link leads to one outside of the plugin.
    {
        const fs::path in = dir / "Reads";
        fs::create_directories(in / "cat" / "data", ec);
        save(in / "cat" / "index.ts", "code"); save(in / "cat" / "data" / "words.txt", "words"); save(dir / "Reads secret.txt", "secret");
        auto get = [&](const std::string& path) {
            std::string out = "none";
            return userplugins::read_from(in, "/u", path, [](const fs::path& p, std::string& all) { all = at(p); return true; }, out) ? out : "no";
        };
        check("code and text", get("/u/cat/index.ts") == "no" && get(in.string() + "/cat/index.ts") == "code");
        auto text = [&](const std::string& path) {
            std::string out;
            return userplugins::read_from(in, in.string(), in.string() + path + "?text", [](const fs::path& p, std::string& all) { all = at(p); return true; }, out) ? out : "no";
        };
        check("a text, also of code", text("/cat/data/words.txt") == "words" && text("/cat/index.ts") == "code");
        check("a folder and a file that isn't there are none", text("/cat/data") == "no" && text("/cat/gone.txt") == "no");
        fs::create_symlink(dir / "Reads secret.txt", in / "cat" / "link.txt", ec);
        if (!ec) {
            check("a link out of the plugin gives nothing", text("/cat/link.txt") == "no");
            fs::create_symlink("data/words.txt", in / "cat" / "near.txt", ec);
            check("one that stays in it does", text("/cat/near.txt") == "words");
            fs::create_directory_symlink(dir, in / "cat" / "out", ec);
            check("nor does a folder that is a link", text("/cat/out/Reads secret.txt") == "no");
            fs::create_directory_symlink(in / "cat", in / "dog", ec);
            check("a plugin whose whole folder is a link has its texts", text("/dog/data/words.txt") == "words" && text("/dog/link.txt") == "no");
        }
    }

    // What is in the plugins folder, and what a link that leads nowhere does to the rest of it: nothing.
    {
        const fs::path in = dir / "Look";
        auto look = [&] { userplugins::Folder f = userplugins::look_into(in, "/u"); std::sort(f.files.begin(), f.files.end()); return f; };
        check("no folder: nothing, and that is all of it", look().listed && look().files.empty());
        fs::create_directories(in / "Two", ec);
        fs::create_directories(in / "notes", ec);
        save(in / "one.tsx", "1"); save(in / "one.d.ts", "1"); save(in / "Two" / "index.ts", "2"); save(in / "three.zip", "3"); save(in / "notes" / "a.md", "4");
        const std::vector<std::string> both = {"/u/Two/index.ts", "/u/one.tsx"};
        check("plugins and zips", look().listed && look().files == both && look().zips == std::vector<std::string>{"three.zip"});
        fs::create_symlink("nowhere", in / ".#one.tsx", ec);
        if (!ec) fs::create_directory_symlink(dir / "gone", in / "Moved", ec);
        if (!ec) {
            check("a link that leads nowhere: the others are there all the same", look().listed && look().files == both);
            fs::create_directory_symlink(in / "Two", in / "Linked", ec);
            check("a link to a plugin is one", look().listed && look().files.size() == 3 && look().files[0] == "/u/Linked/index.ts");
            fs::remove(in / "Linked", ec);
            // (what "ln -s MyTool <plugins folder>" makes in the folder that MyTool is in)
            fs::create_symlink("MyTool", in / "MyTool", ec);
            fs::create_directory(in / "Round", ec);
            fs::create_symlink("index.tsx", in / "Round" / "index.tsx", ec);
            save(in / "Round" / "index.js", "r");
            check("a link to itself: the same, also for an index file", look().listed && look().files == std::vector<std::string>{"/u/Round/index.js", "/u/Two/index.ts", "/u/one.tsx"});
            fs::remove_all(in / "Round", ec);
            fs::create_symlink("gone.zip", in / "far.zip", ec);
            auto unseen = look().unseen;
            std::sort(unseen.begin(), unseen.end());
            const auto cards = look();
            check("... only the one to itself has a card of its own, and the others when they are known", cards.shut.size() == 1 && cards.shut[0].name == "MyTool" && cards.shut[0].why.find("leads to itself") != std::string::npos &&
                  cards.away.size() == 2 && std::any_of(cards.away.begin(), cards.away.end(), [](const auto& b) { return b.name == "far.zip" && b.folder == "far/"; }));
            check("... and it is known which ones say nothing now", unseen == std::vector<std::string>{".#one.tsx", "Moved", "MyTool", "far", "far.zip"});
            for (const char* n : {".#one.tsx", "Moved", "MyTool", "far.zip"}) fs::remove(in / n, ec);
        }
        ec.clear();
#ifndef _WIN32
        // (root may look into every folder)
        if (geteuid() != 0) {
            fs::create_directory(in / "Shut", ec);
            save(in / "Shut" / "index.ts", "3");
            fs::create_directory_symlink(in / "Shut" / "deep", in / "Into", ec);
            fs::permissions(in / "Shut", fs::perms::none, ec);
            auto f = look();
            std::sort(f.unseen.begin(), f.unseen.end());
            std::sort(f.shut.begin(), f.shut.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
            check("... with a card", f.shut.size() == 2 && f.shut[0].why.find("what this link leads to") != std::string::npos && f.shut[1].folder == "Shut/" && f.shut[1].why.find("look into this folder. Check its permissions") != std::string::npos);
            check("a folder that nobody may look into, and a link to a place in it: the others are there all the same", f.listed && f.files == both && f.unseen == std::vector<std::string>{"Into", "Shut"});
            fs::permissions(in / "Shut", fs::perms::owner_all, ec);
        }
#endif
    }

    // "Add Plugin": into the folder, and nothing that was there is lost.
    {
        const fs::path me = dir / "Add", in = me / "userplugins", away = me / "userplugins-removed";
        auto add = [&](const char* name, const std::string& bytes) { return user_add::add(me, name, bytes, save); };
        check("no file window: said why", user_add::not_opened("", "there is no file dialog, install xdg-desktop-portal, zenity or kdialog").text ==
              "There is no file dialog, install xdg-desktop-portal, zenity or kdialog." && !user_add::not_opened("", "x").ok);
#ifdef _WIN32
        check("something can't be moved: Windows' own words", std::string(user_remove::stuck("Close it.")) == "Close it.");
#else
        check("something can't be moved: no program is to blame", std::string(user_remove::stuck("Close it.")).find("Check the permissions") == 0);
#endif
        check("a file that can't be opened", user_add::not_opened("a.tsx", "could not open the file").text == "The file couldn't be opened.");
#ifndef _WIN32
        // (root may write everywhere, so there the save works)
        {
            const fs::path shut = dir / "Shut";
            fs::create_directories(shut / "userplugins", ec);
            fs::create_directories(shut / "userplugins-removed", ec);
            fs::permissions(shut / "userplugins", fs::perms::owner_read | fs::perms::owner_exec, ec);
            const auto no = user_add::add(shut, "one.tsx", "1", save);
            check("a folder that isn't writable: the permissions are named, no program is", no.ok || (no.text.find("permissions") != std::string::npos && no.text.find("programs") == std::string::npos));
            check("... and nothing stays behind", no.ok || fs::is_empty(shut / "userplugins-removed", ec));
            fs::permissions(shut / "userplugins", fs::perms::owner_all, ec);
        }
#endif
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
        {
            const fs::path there = dir / "Taken";
            fs::create_directories(there / "Cat");
            for (const char* name : {"Dog.zip", "fox.tsx", "notes.txt"}) std::ofstream(there / name) << "x";
            auto has = [&](const char* name) { const std::string s = user_add::taken(there, name); return s.empty() ? "" : s.substr(0, s.find(" in your plugins folder")); };
            check("a plugin that is there already, as a folder, a zip or a file, and in other letters", has("Cat.zip") == "You already have Cat" && has("cat.tsx") == "You already have Cat" && has("DOG.zip") == "You already have Dog.zip" &&
                  has("dog.js") == "You already have Dog.zip" && has("Fox.zip") == "You already have fox.tsx");
            check("... and one that isn't", has("Ca.zip").empty() && has("Cats.zip").empty() && has("notes.zip").empty() && user_add::taken(there / "none", "Cat.zip").empty());
        }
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
