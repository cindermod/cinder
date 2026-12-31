// core/user_address.h, core/user_pick.h and core/user_link.h: a plugin from the address of a repository, a folder or a file
// on GitHub, or out of a zip with several. sh test/user_pick_test.sh (from runtime).
#include "core/user_link.h"
#include "core/user_zips.h"
#include "zip_fixture.h"
#include <chrono>
#include <cstdio>

using namespace user_link;
void vp_log(const char*, ...) {}
static int bad = 0, all = 0;
static void check(const std::string& what, bool ok, const std::string& got = "") {
    all++;
    if (ok) return;
    bad++;
    printf("FAIL %s\n    got %s\n", what.c_str(), got.c_str());
}
static void same(const std::string& what, const std::string& got, const std::string& want) { check(what + ": " + want, got == want, got); }

using zip_fixture::File;
using zip_fixture::zip;
static std::string plugin(const std::string& name, const std::string& more = "") { return more + "\nexport default definePlugin({ name: \"" + name + "\" });\n"; }
static std::string ids(const std::vector<user_pick::One>& found) {
    std::string out;
    for (const auto& one : found) out += (out.empty() ? "" : " ") + one.name + ":" + one.at() + (one.folder ? "/" : "") + (one.again ? "!" : "");
    return out;
}
static std::string list(const std::vector<std::string>& s) {
    std::string out;
    for (const auto& one : s) out += (out.empty() ? "" : " ") + one;
    return out;
}
static std::string names(const Got& g) {
    std::string out;
    for (const auto& [name, src] : g.files) out += (out.empty() ? "" : " ") + name;
    return out;
}
static FetchResult ok(std::string body, int status = 200) {
    FetchResult r;
    r.status = status, r.body = std::move(body);
    return r;
}
// As GitHub answers: everything in a folder with the commit in its name, and the commit behind the list of files.
static std::string repository(std::vector<File> files, const std::string& commit = "7fd1a60") {
    const std::string top = "pets-" + commit.substr(0, 7) + "/";
    for (File& f : files) f.name = top + f.name;
    files.insert(files.begin(), {top, ""});
    return zip(files, commit);
}
static Answer asked(const std::string& address, const std::string& body, const std::string& installed = "") {
    return answer(user_address::read(address, !installed.empty()), 0, ok(body), installed);
}

static void addresses() {
    // what is typed -> the zips that are asked for, one after the other, and the place in each
    struct { const char *typed, *zips; } good[] = {
        {"https://github.com/alice/pets", "HEAD:"},
        {"github.com/alice/pets", "HEAD:"},
        {"GitHub.com/alice/pets/", "HEAD:"},
        {"www.github.com/alice/pets", "HEAD:"},
        {"https://github.com/alice/pets.git", "HEAD:"},
        {"https://github.com/alice/pets?tab=readme-ov-file#install", "HEAD:"},
        {"https://github.com/alice/pets/tree/main", "main:"},
        {"https://github.com/alice/pets/tree/main/", "main:"},
        {"https://github.com/alice/pets/tree/main/cat", "main:cat main/cat:"},
        {"https://github.com/alice/pets/tree/HEAD/src/userplugins/cat", "HEAD:src/userplugins/cat HEAD/src:userplugins/cat HEAD/src/userplugins:cat HEAD/src/userplugins/cat:"},
        {"https://github.com/alice/pets/tree/a/b/c/d/e/f", "a:b/c/d/e/f a/b:c/d/e/f a/b/c:d/e/f a/b/c/d:e/f"},
        {"https://github.com/alice/pets/tree/feat%2Fbig/cat", "feat/big:cat feat/big/cat:"},
        {"https://github.com/alice/pets/tree/refs/heads/main/cat", "refs/heads/main:cat refs/heads/main/cat:"},
        {"https://github.com/alice/pets/tree/main/my%20cat", "main:my cat main/my%20cat:"},
        {"https://github.com/alice/pets/blob/main/cat.tsx", "main:cat.tsx"},
        {"https://github.com/alice/pets/blob/main/cat/index.tsx#L4", "main:cat/index.tsx main/cat:index.tsx"},
        {"https://github.com/alice/pets/raw/main/cat.tsx", "main:cat.tsx"},
        {"https://raw.githubusercontent.com/alice/pets/main/cat.tsx", "main:cat.tsx"},
        {"raw.githubusercontent.com/alice/pets/refs/heads/main/cat.tsx", "refs/heads/main:cat.tsx"},
        {"https://github.com/alice/pets/archive/HEAD.zip", "HEAD:"},
        {"https://github.com/alice/pets/archive/refs/heads/feat/big.zip", "refs/heads/feat/big:"},
        {"https://github.com/alice/pets/archive/refs/tags/v1.2.zip", "refs/tags/v1.2:"},
        {"https://codeload.github.com/alice/pets/zip/refs/heads/main", "refs/heads/main:"},
    };
    for (const auto& [typed, zips] : good) {
        const auto a = user_address::read(typed);
        std::string got = a.problem;
        for (size_t n = 0; a.github() && n < a.tries(); n++) {
            std::string z = a.zip(n);
            const std::string before = "https://github.com/alice/pets/archive/";
            if (z.compare(0, before.size(), before) == 0) z = z.substr(before.size(), z.size() - before.size() - 4);
            got += (got.empty() ? "" : " ") + z + ":" + a.path(n);
        }
        same(typed, got, zips);
    }
    // a file that is taken as it is, from any server
    struct { const char *typed, *url, *name; } direct[] = {
        {"https://example.com/x/my%20cat.tsx?raw=1", "https://example.com/x/my%20cat.tsx?raw=1", "my cat.tsx"},
        {"example.com/cat.zip", "https://example.com/cat.zip", "cat.zip"},
        {"https://github.com/alice/pets/releases/download/v1/Cat.zip", "https://github.com/alice/pets/releases/download/v1/Cat.zip", "Cat.zip"},
        {"https://github.com/alice/pets/blob/main/out/Cat.zip", "https://github.com/alice/pets/raw/main/out/Cat.zip", "Cat.zip"},
        {"https://raw.githubusercontent.com/alice/pets/main/cat.tsx?token=ABC", "https://raw.githubusercontent.com/alice/pets/main/cat.tsx?token=ABC", "cat.tsx"},
        {"https://github.com.example.com/alice/pets/cat.js", "https://github.com.example.com/alice/pets/cat.js", "cat.js"},
    };
    for (const auto& [typed, url, name] : direct) {
        const auto a = user_address::read(typed);
        same(typed, a.problem + (a.github() ? "a repository" : a.url + " " + a.name), std::string(url) + " " + name);
    }
    for (const char* odd : {"", "hello", "http://github.com/alice/pets", "ftp://github.com/alice/pets", "git@example.com:alice/pets.git", "ssh://git@example.com/alice/pets", "https://me@example.com/alice/pets", "https://me:word@example.com/alice/pets",
                            "https://github.com", "https://github.com/", "https://github.com/alice", "https://github.com/alice/", "https://github.com/alice/pe%2Fts", "https://github.com/al%69ce%00/pets", "https://github.com/alice/pets/tree/main/../../x",
                            "https://github.com/alice/pets/tree/main/%2e%2e/x", "https://github.com/alice/pets/tree/main/a%2Fb", "https://github.com/alice/pets/tree/main/a%5Cb", "https://github.com/alice/pets/tree/main/%zz", "https://github.com/alice/pets/tree/main/%ff",
                            "https://github.com/alice/pets/tree", "https://github.com/alice/pets/issues/4", "https://github.com/alice/pets/pulls", "https://github.com/alice/pets/releases", "https://github.com/alice/pets/blob/main", "https://github.com/alice/pets/blob/main/README.md",
                            "https://github.com/alice/pets/blob/refs/heads/cat.tsx", "https://github.com/ali ce/pets", "https://github.com/alice/p\xc3\xa4ts", "https://codeload.github.com/alice/pets", "https://example.com/pets", "example.com", "javascript:alert(1)", "C:\\pets\\cat.tsx", "/home/you/cat.tsx"})
        check(std::string("refused: ") + odd, !user_address::read(odd).problem.empty(), odd);
    check("a very long one", !user_address::read("github.com/alice/" + std::string(3000, 'a')).problem.empty());
    same("where it is from", user_address::from("https://github.com/alice/pets/tree/main/cat"), "github.com/alice/pets");
    same("... at the top", user_address::from("https://github.com/alice/pets"), "github.com/alice/pets");
    same("... another server", user_address::from("https://example.com:8443/alice/pets.zip"), "example.com:8443");
}

static void finds() {
    auto in = [](std::vector<File> files, const std::string& below = "") { return ids(user_pick::Files(repository(std::move(files)), "pets").find(below)); };
    same("the repository is the plugin", in({{"README.md", "definePlugin("}, {"index.tsx", plugin("Cat")}, {"api.ts", ""}, {"test/index.ts", plugin("Test")}, {"scripts/new.ts", plugin("New")}}), "Cat:/");
    same("... also when it has others below: its own index wins", in({{"index.ts", plugin("Cat")}, {"dog/index.ts", plugin("Dog")}}), "Cat:/");
    same("one folder", in({{"cat/index.tsx", plugin("Cat")}, {"cat/paw.ts", ""}, {"eslint.config.js", ""}}), "Cat:cat/");
    same("src/userplugins", in({{"src/userplugins/cat/index.tsx", plugin("Cat")}}), "Cat:src/userplugins/cat/");
    same("several, by their names", in({{"zebra/index.ts", plugin("Ant")}, {"ant/index.ts", plugin("zebra")}, {"mouse.tsx", plugin("Mouse")}}), "Ant:zebra/ Mouse:mouse.tsx zebra:ant/");
    same("below a folder of it", in({{"a/cat/index.ts", plugin("Cat")}, {"a/dog.ts", plugin("Dog")}, {"b/index.ts", plugin("Bee")}}, "A"), "Cat:a/cat/ Dog:a/dog.ts");
    same("a folder that is a plugin", in({{"a/cat/index.ts", plugin("Cat")}, {"a/cat/more/index.ts", plugin("More")}}, "a/cat"), "Cat:a/cat/");
    same("no such folder", in({{"cats/index.ts", plugin("Cat")}}, "cat"), "");
    same("the index file leaves it to another one", in({{"cat/index.ts", "export { default } from \"./main\";"}, {"cat/main.tsx", plugin("Cat")}, {"cat/deep/other.ts", plugin("Other")}}), "Cat:cat/ Other:cat/deep/other.ts");
    same("two files with it in one folder", in({{"cat/index.ts", plugin("Cat")}, {"cat/old.ts", plugin("Old")}}), "Cat:cat/");
    same("an index file that has nothing to do with them (Vencord's own)", in({{"src/plugins/index.ts", "import Plugins from \"~plugins\";"}, {"src/plugins/cat/index.ts", plugin("Cat")}, {"src/plugins/dog.ts", plugin("Dog")}, {"src/plugins/_api/badges.ts", plugin("BadgeAPI")},
          {"src/utils/types.ts", "export default function definePlugin<P>(p: P) { return p; }\nexport function definePlugin(p) {}"}, {"src/userplugins/zoo/index.ts", plugin("Zoo")}}), "Zoo:src/userplugins/zoo/ Cat:src/plugins/cat/ Dog:src/plugins/dog.ts");
    same("the same name twice, and in other letters", in({{"a/index.ts", plugin("Cat")}, {"b/index.ts", plugin("cat")}, {"c/index.ts", plugin("Dog")}}), "Cat:a/! cat:b/! Dog:c/");
    same("a name that isn't plain text: its folder's or file's, or the repository's", in({{"a/cat/index.ts", "definePlugin({ name: NAME })"}, {"a/dog.tsx", "definePlugin(all)"}}), "cat:a/cat/ dog:a/dog.tsx");
    same("...", in({{"index.ts", "const p = { name: 'x' }; export default definePlugin(p)"}}), "pets:/");
    same("none", in({{"index.ts", "definePluginSettings({}); myDefinePlugin(1); definePlugin;"}, {"a.d.ts", plugin("Types")}, {"a.test.ts", plugin("Test")}, {".github/x.ts", plugin("Hidden")}, {"dist/x.js", plugin("Built")}, {"node_modules/y/index.js", plugin("Other")}}), "");
    same("nothing at all", in({}), "");

    // What is hostile, or only odd.
    auto why = [](std::vector<File> files) { return user_pick::Files(zip(files), "x").problem(); };
    for (const char* n : {"/index.ts", "../index.ts", "a/../../index.ts", "a\\..\\index.ts", "\\\\server\\a.ts", "a/.."})
        check(std::string("a path that leads out of it: nothing of the zip is used: ") + n, why({{"index.ts", plugin("Cat")}, {n, ""}}).find("isn't allowed") != std::string::npos);
    same("a name that no Windows has, or a link: only that is left out", in({{"docs/a: b.ts", plugin("Odd")}, {"link/index.ts", "../../secret", 0, -1, 0, 0120777}, {"cat/index.ts", plugin("Cat")}}), "Cat:cat/");
    check("a password", why({{"index.ts", "", 0, -1, 0, 0, 1}}).find("password") != std::string::npos);
    const auto t0 = std::chrono::steady_clock::now();
    std::vector<File> many;
    std::string deep;
    for (int i = 0; i < 200; i++) deep += "a/", many.push_back({deep + "index.ts", "import \"./a\"; import \"" + std::string("./a/a") + "\";"}), many.push_back({deep + "x.ts", plugin("X" + std::to_string(i))});
    check("folders in folders", user_pick::Files(zip(many), "x").find("").size() == 200);
    std::vector<File> lots;
    for (int i = 0; i < 6000; i++) lots.push_back({"p" + std::to_string(i) + "/index.ts", plugin("P" + std::to_string(i))});
    check("not more than the list can hold", user_pick::Files(zip(lots), "x").find("").size() == user_pick::kMostPlugins);
    const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    check("... in time", s < 20, std::to_string(s));
}

static void packs() {
    const std::vector<File> cat{{"src/cat/index.tsx", plugin("Cat", "import { a } from \"./Paw\"; import lib from \"purr\"; import { b } from \"../shared/b\"; import \"../gone\";")}, {"src/cat/Paw.ts", "export const a = 1;"}, {"src/cat/purr.js", "export default 1"},
                                {"src/cat/native.ts", "export const n = 1;"}, {"src/cat/unused.ts", ""}, {"src/cat/README.md", "x"}, {"src/shared/b.ts", "secret"}, {"src/dog.tsx", plugin("Dog")}, {"src/fox.ts", plugin("Fox", "import \"./den/hole\";")}, {"src/den/hole.ts", "import \"../fox\";"}, {"src/den/more.ts", ""}};
    Answer a = asked("github.com/alice/pets", repository(cat));
    same("a list", ids(a.several.all), "Cat:src/cat/ Dog:src/dog.tsx Fox:src/fox.ts");
    check("... and nothing to save yet", a.got.bytes.empty() && a.got.name.empty() && a.got.problem.empty());
    const Got g = a.several.make(0);
    same("only what Cinder reads of it, as it is written there", names(g), "Paw.ts index.tsx native.ts purr.js");
    same("called after the plugin", g.name + " " + g.index + " " + g.key() + " " + g.problem, "Cat.zip index.tsx Cat/index.tsx ");
    same("a file beside its folder isn't added, and that is said", list(g.outside), "src/shared/b.ts");
    same("the address knows the branch and the folder", g.url, "https://github.com/alice/pets/tree/HEAD/src/cat");
    same("where it is from", g.from, "github.com/alice/pets, folder src/cat");
    same("Cinder's own card names every file", listed(g), "It has 4 files: Paw.ts, index.tsx, native.ts, purr.js.");
    userplugins::Zip z(g.bytes, userplugins::kMaxBytes);
    std::string src;
    check("the loader reads it", z.problem().empty() && z.index() == "index.tsx" && z.read("paw.ts", src) && src == "export const a = 1;" && z.names().size() == 4, z.problem());
    check("... and what is in the zip is what was shown", [&] { for (const auto& [name, was] : g.files) if (!z.read(name, src) || src != was) return false; return true; }());
    const Got dog = a.several.make(1), fox = a.several.make(2);
    same("a single file stays one", dog.name + " " + dog.index + " " + names(dog) + " " + dog.url, "Dog.tsx  Dog.tsx https://github.com/alice/pets/blob/HEAD/src/dog.tsx");
    check("... byte by byte", dog.bytes == cat[7].data && listed(dog).empty());
    check("a single file with others beside it that lead back to it can't be put together: said, not guessed", fox.problem.find("can't put together") != std::string::npos && fox.bytes.empty(), names(fox) + fox.problem);
    const Got hen = asked("github.com/alice/pets", repository({{"hen.ts", plugin("Hen", "import \"./egg\";")}, {"egg/index.ts", "import \"./shell\";"}, {"egg/shell.ts", ""}, {"other.ts", ""}})).got;
    same("a single file with others: a zip, in which it is the index file", hen.name + ": " + names(hen) + " " + hen.url + hen.problem, "Hen.zip: egg/index.ts egg/shell.ts index.ts https://github.com/alice/pets/blob/HEAD/hen.ts");
    check("a click on a list that is gone", !a.several.make(99).problem.empty());

    // the same files are the same zip, whatever the commit and the order
    std::vector<File> turned(cat.rbegin(), cat.rend());
    turned.push_back({"src/new/index.ts", plugin("New")});
    const Got later = asked(g.url, repository(turned, "0000001"), "Cat.zip").got;
    check("an update from the same folder: nothing new", later.bytes == g.bytes && later.name == "Cat.zip" && later.problem.empty(), later.problem);
    same("... and its address stays", later.url, g.url);
    std::vector<File> next = cat;
    next[1].data = "export const a = 2;", next[0].data = plugin("Lion", "import \"./Paw\";");
    const Got lion = asked(g.url, repository(next), "Cat.zip").got;
    check("a new version: the file keeps its name", lion.name == "Cat.zip" && lion.bytes != g.bytes && names(lion) == "Paw.ts index.tsx native.ts", names(lion) + lion.problem);
    check("an update never becomes another plugin of the repository", !asked(g.url, repository({{"src/dog/index.ts", plugin("Dog")}}), "Cat.zip").got.problem.empty());
    check("... nor a list", asked("https://github.com/alice/pets", repository(cat), "Pets.zip").several.all.empty());
    check("a single file: its update", asked(dog.url, repository(cat), "Dog.tsx").got.bytes == dog.bytes);
    next[7].data = plugin("Dog", "import \"./den/more\";");
    check("... that has got a second file: said", asked(dog.url, repository(next), "Dog.tsx").got.problem.find("made of other files now") != std::string::npos);
    next[7].name = "src/dog.js", next[7].data = plugin("Dog");
    check("... or is called otherwise", !asked(dog.url, repository(next), "Dog.tsx").got.problem.empty());

    // one hit goes straight on
    const Answer one = asked("https://github.com/alice/pets/tree/main/cat", repository({{"cat/index.ts", plugin("Cat")}}));
    check("one plugin: no list", one.got.name == "Cat.zip" && one.several.all.size() == 1 && one.got.url == "https://github.com/alice/pets/tree/main/cat", one.got.url + one.got.problem);
    same("the repository itself", asked("github.com/alice/pets", repository({{"index.ts", "definePlugin(x)"}})).got.name + " " + asked("github.com/alice/pets", repository({{"index.ts", "definePlugin(x)"}})).got.url, "pets.zip https://github.com/alice/pets");
    same("a branch with a slash is remembered as one", answer(user_address::read("github.com/alice/pets/tree/feat/big/cat"), 1, ok(repository({{"cat/index.ts", plugin("Cat")}})), "").got.url, "https://github.com/alice/pets/tree/feat%2Fbig/cat");
    same("... and asked for as one", user_address::read("https://github.com/alice/pets/tree/feat%2Fbig/cat", true).zip(0) + " " + std::to_string(user_address::read("https://github.com/alice/pets/tree/feat%2Fbig/cat/x", true).tries()), "https://github.com/alice/pets/archive/feat/big.zip 1");
    same("the address of its index file is the plugin's folder", asked("github.com/alice/pets/blob/HEAD/src/cat/index.tsx", repository(cat)).got.url, g.url);
    check("a file that is only a part", asked("github.com/alice/pets/blob/HEAD/src/cat/Paw.ts", repository(cat)).got.problem.find("folder it is in") != std::string::npos);
    same("a folder with a space or a sign in its name", asked("github.com/alice/pets", repository({{"my #1 cat/index.ts", plugin("Cat")}})).got.url, "https://github.com/alice/pets/tree/HEAD/my%20%231%20cat");
    check("... comes back", asked("https://github.com/alice/pets/tree/HEAD/my%20%231%20cat", repository({{"my #1 cat/index.ts", plugin("Cat")}}), "Cat.zip").got.problem.empty());
    check("no plugin there", asked("github.com/alice/pets", repository({{"a.ts", ""}})).got.problem == "There is no plugin at this address.");

    // names
    for (const auto& [name, file] : std::map<std::string, std::string>{{"Cat", "Cat.zip"}, {"../../Cat", "Cat.zip"}, {"a/b:c*", "abc.zip"}, {"CON", "cat.zip"}, {"com1.x", "cat.zip"}, {"index", "cat.zip"}, {"...", "cat.zip"}, {"Cat. ", "Cat.zip"}, {"C\xe2\x80\xae\xe2\x80\x8b" "at", "Cat.zip"}, {"K\xc3\xa4tzchen", "K\xc3\xa4tzchen.zip"}, {std::string(500, 'x'), std::string(60, 'x') + ".zip"}, {"", "cat.zip"}})
        same("the file of a plugin called " + name.substr(0, 20), asked("github.com/alice/pets", repository({{"cat/index.ts", plugin(name)}})).got.name, file);
    same("name.d.ts would only be types", asked("github.com/alice/pets", repository({{"x.ts", plugin("Cat.d")}})).got.name, "Cat.ts");

    // in other letters
    const Got letters = asked("github.com/alice/pets", repository({{"Cat/index.ts", plugin("Cat", "import \"./paw\"; import \"./Paw\";")}, {"Cat/PAW.ts", ""}})).got;
    check("an import in other letters: one file", names(letters) == "PAW.ts index.ts" && letters.problem.empty(), names(letters) + letters.problem);
    const auto twice = repository({{"Cat/index.ts", plugin("Cat", "import \"./paw\";")}, {"Cat/paw.ts", "1"}, {"Cat/Paw.ts", "2"}, {"dog/index.ts", plugin("Dog")}, {"docs/a.ts", ""}, {"docs/A.ts", ""}});
    const Answer both = asked("github.com/alice/pets", twice);
    check("two files that differ only in that: this plugin is refused, the others aren't", both.several.make(0).problem.find("upper and lower case") != std::string::npos && both.several.make(1).problem.empty() && both.several.make(1).bytes.size() > 10, ids(both.several.all));
    check("too much code", asked("github.com/alice/pets", repository({{"index.ts", plugin("Cat", "//" + std::string(6 << 20, 'x'))}})).got.problem.find("5 MB") != std::string::npos);
    check("a repository that was cut off", !asked("github.com/alice/pets", repository(cat).substr(0, 900)).got.problem.empty());
}

// The hash that the plugins folder gets for this file, as the start reads it.
static std::string installed(const std::string& name, const std::string& bytes) {
    userplugins::Disk d;
    d.folder = "/u";
    d.read = [&](const std::string& path, std::string& out) { return path == "/u/" + name && (out = bytes, true); };
    userplugins::Zips zips;
    if (userplugins::zip_file(name)) zips.add(d, name, true, bytes), zips.into(d);
    else d.keys.push_back(name);
    return d.keys.empty() ? "" : userplugins::collect(d.folder, d.keys[0], d.read).hash;
}

static void commits_of() {
    const std::string first(40, 'a'), second = "0123456789abcdef0123456789abcdef01234567", sha256(64, 'c');
    const std::vector<File> cat{{"cat/index.tsx", plugin("Cat", "import \"./Paw\"; import \"purr\";")}, {"cat/Paw.ts", "1"}, {"cat/purr.js", ""}, {"cat/native.ts", ""}, {"dog.ts", plugin("Dog")}};
    const Answer a = asked("github.com/alice/pets", repository(cat, first));
    Got g = a.several.make(0), dog = a.several.make(1);
    same("the commit is in the zip that GitHub made", g.commit + " " + commits(g), first + " Commit " + first + ".");
    same("... of a single file too", dog.commit, first);
    check("... and it isn't in what is saved, which stays the same with every commit", g.bytes.find(first) == std::string::npos && asked(g.url, repository(cat, second), "Cat.zip").got.bytes == g.bytes);
    same("a newer kind of commit", asked("github.com/alice/pets/tree/HEAD/cat", repository(cat, sha256)).got.commit, sha256);
    for (const std::string& odd : {std::string(), std::string("7fd1a60"), std::string(40, 'A'), std::string(41, 'a'), first + "\n" + first, "Commit " + std::string(33, 'a')})
        same("one that GitHub doesn't name (" + odd.substr(0, 9) + "): said", commits(asked("github.com/alice/pets/tree/HEAD/cat", repository(cat, odd)).got), "GitHub didn't say which commit this is.");
    same("a file of GitHub's without its repository", commits(asked("https://github.com/alice/pets/releases/download/v1/cat.ts", "x").got), "GitHub didn't say which commit this is.");
    same("a file from elsewhere has none, whatever its zip says", commits(asked("https://example.com/pets.zip", repository(cat, first)).several.make(0)) + commits(picked("pets.zip", repository(cat, first)).make(0)) + commits(asked("https://example.com/cat.ts", "x").got), "");

    // it is remembered for the files that the folder has then
    tie(g), tie(dog);
    check("... as the loader reads them", g.hash.size() == 64 && g.hash == installed("Cat.zip", g.bytes) && dog.hash == installed("Dog.ts", dog.bytes) && g.hash != dog.hash, g.hash + " " + installed("Cat.zip", g.bytes));
    std::vector<File> next = cat;
    next[1].data = "2";
    Got later = asked(g.url, repository(next, second), "Cat.zip").got;
    later.previous = g.bytes;
    tie(later);
    check("an update knows which files it takes the place of", later.was_key == g.key() && later.was_hash == g.hash && later.hash == installed("Cat.zip", later.bytes) && later.hash != g.hash);
    later.was = first;
    same("... and names both", commits(later), "Installed: commit " + first + ".\nNew: commit " + second + ".");
    later.was = later.commit = "";
    same("... or that it can't", commits(later), "Installed: commit not known.\nNew: commit not known.");
    later.bytes = later.previous, later.was = first, later.commit = second;
    same("the plugin didn't change", commits(later), "Installed: commit " + first + ".\nOn GitHub now, with the same files: commit " + second + ".");
    Got none = dog;
    none.problem = "no", none.hash = "";
    tie(none);
    check("nothing is tied to what can't be used", none.hash.empty());
}

static void answers() {
    const auto a = user_address::read("github.com/alice/pets/tree/feat/big/cat");
    auto gives = [&](int status, size_t tried, const char* error = "") { FetchResult r = ok("", status); r.error = error; return answer(a, tried, r, ""); };
    check("nothing on the first name of the branch: the next one", gives(404, 0).next && gives(404, 1).next && !gives(404, 2).next);
    same("... then it is said", gives(404, 2).got.problem, "GitHub has nothing at this address, or it's private.");
    for (int limit : {403, 429}) check("GitHub's limit ends it at once", !gives(limit, 0).next && gives(limit, 0).got.problem.find("Try again in some minutes") != std::string::npos);
    check("a bad day of GitHub's", gives(502, 0).got.problem.find("Try again later") != std::string::npos && !gives(502, 0).next);
    check("a download that stops", gives(0, 0, "response interrupted").got.problem.find("didn't work") != std::string::npos);
    check("too big", gives(0, 0, "response too large").got.problem.find("20 MB") != std::string::npos);
    FetchResult big;
    big.error = "response too large";
    const Answer file = answer(user_address::read("raw.githubusercontent.com/alice/pets/main/a/cat.ts"), 0, big, "");
    check("... for a single file: the file alone", file.alone.url == "https://github.com/alice/pets/raw/main/a/cat.ts" && file.alone.name == "cat.ts" && !file.alone.github());
    check("... not for an index file", answer(user_address::read("github.com/alice/pets/blob/main/cat/index.ts"), 0, big, "").alone.url.empty());

    // addresses from before, whose files were kept as they came
    for (const char* old : {"https://github.com/alice/pets/archive/refs/heads/main.zip", "https://raw.githubusercontent.com/alice/pets/main/cat.ts", "https://github.com/alice/pets/raw/main/cat.ts", "https://github.com/alice/pets/releases/download/v1/cat.zip", "https://example.com/cat.zip"})
        check(std::string("an old address goes on: ") + old, !user_address::read(old, true).github() && user_address::read(old, true).problem.empty() && user_address::read(old, true).url == old);
    const std::string whole = repository({{"index.ts", plugin("Cat")}});
    check("... with the bytes that came", asked("https://github.com/alice/pets/archive/refs/heads/main.zip", whole, "main.zip").got.bytes == whole);

    // a zip on another server
    const std::string both = zip({{"pets/cat/index.ts", plugin("Cat")}, {"pets/dog.ts", plugin("Dog")}});
    const Answer list = asked("https://example.com/pets.zip#x", both);
    same("another server's zip with several", ids(list.several.all), "Cat:cat/ Dog:dog.ts");
    const Got cat = list.several.make(0), dog = list.several.make(1);
    same("its address has the place", cat.url + " " + dog.url, "https://example.com/pets.zip#plugin=cat https://example.com/pets.zip#file=dog.ts");
    same("... which isn't asked for", user_address::read(cat.url, true).url, "https://example.com/pets.zip");
    check("... and its update finds it", asked(cat.url, both, "Cat.zip").got.bytes == cat.bytes && asked(dog.url, both, "Dog.ts").got.bytes == dog.bytes && !cat.bytes.empty());
    check("a zip that is one plugin is kept as it is", asked("https://example.com/cat.zip", whole).got.bytes == whole && !asked("https://example.com/cat.zip", whole).got.made);
    check("a zip without one says what it said", asked("https://example.com/cat.zip", zip({{"a.ts", ""}})).got.problem.find("no index.tsx") != std::string::npos);

    // "Add Plugin"
    check("a zip of this computer: one plugin goes the old way", picked("cat.zip", whole).all.empty() && picked("cat.ts", "x").all.empty() && picked("cat.zip", "no zip").all.empty());
    const Several here = picked("pets-main.zip", both);
    same("several", ids(here.all) + " " + here.from, "Cat:cat/ Dog:dog.ts pets-main.zip");
    check("... which come from no address", here.make(0).url.empty() && here.make(0).from == "pets-main.zip, folder cat" && here.make(0).bytes == cat.bytes);
    same("one that lies deep, beside other things", ids(picked("x.zip", zip({{"a/b.ts", ""}, {"a/c/d/index.ts", plugin("Cat")}})).all), "Cat:c/d/");
    check("one with links", picked("x.zip", zip({{"cat/index.ts", plugin("Cat")}, {"dog/index.ts", plugin("Dog")}, {"l.ts", "/etc/passwd", 0, -1, 0, 0120777}})).all.size() == 2);

    // the card, and what may be saved
    Pending pending;
    Got g = here.make(0);
    const std::string bytes = g.bytes;
    check("exactly these bytes are saved", pending.begin(1, g) && pending.answer(1, true).bytes == bytes);
    Got many;
    many.index = "index.ts", many.made = true;
    for (int i = 0; i < 25; i++) many.files["f" + std::to_string(100 + i) + "\xe2\x80\xae.ts"] = "";
    check("many files on the card", listed(many).find("It has 25 files: f100.ts, ") == 0 && listed(many).find("f119.ts and 5 more.") != std::string::npos, listed(many));
}

int main() {
    addresses();
    finds();
    packs();
    commits_of();
    answers();
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
