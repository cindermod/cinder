// core/dev_log.h: plugin-dev.log has places in a plugin's own source and is only for whoever runs Discord.
// sh test/dev_log_test.sh DIR JUMP_LINE (from runtime, after tools/build_plugins.mjs)
#include "core/dev_log.h"
#include <cstdio>
#include <sys/stat.h>

static int bad = 0, all = 0;
static void check(const char* what, const std::string& got, const std::string& want) {
    all++;
    if (got == want) return;
    bad++;
    printf("FAIL %s\n    got  %s\n    want %s\n", what, got.c_str(), want.c_str());
}
static std::string read(const std::filesystem::path& p) { std::ifstream f(p, std::ios::binary); return {std::istreambuf_iterator<char>(f), {}}; }

int main(int argc, char** argv) {
    namespace fs = std::filesystem;
    if (argc < 5) return 2;
    const fs::path dir = argv[1], file = dir / "plugin-dev.log";
    const std::string at = argv[2], line = argv[3], name = argv[4];   // a place in the built bundle, and where it is in the source

    // "AAAA,CAAC;;ACDA": line 1: (0 -> a:1, 1 -> a:1), line 3: (0 -> b:0)
    const SourceMap map(R"({"version":3,"sources":["../../../../plugins/x/index.tsx","../../../../plugins/x/b.ts"],"mappings":"AAEA,CACA;;ACHA"})");
    check("a line of the source", map.place(1, 1), "plugins/x/index.tsx:3");
    check("the part of the line that it is in", map.place(1, 9), "plugins/x/index.tsx:4");
    check("another file", map.place(3, 5), "plugins/x/b.ts:1");
    check("a line that is in no source", map.place(2, 1) + map.place(99, 1) + map.place(0, 0), "");
    for (const char* broken : {"", "[]", "{}", R"({"sources":[],"mappings":"AAAA"})", R"({"sources":["a"],"mappings":"!!"})", R"({"sources":["a"],"mappings":"gggggggggggg"})", R"({"sources":[1],"mappings":1})"})
        check(broken, SourceMap(broken).place(1, 1), "");

    DevLog off;
    off.write("log", "nothing");
    check("off: no file", off.on() || fs::exists(file) ? "on" : "off", "off");

    { std::ofstream(file) << "the last start"; }
    fs::permissions(file, fs::perms(0644));
    struct stat last{}, now{};
    stat(file.c_str(), &last);
    DevLog log;
    check("opens", log.open(file, ".") ? "yes" : "no", "yes");
    check("another file than the last start's, for whoever reads that one", stat(file.c_str(), &now) == 0 && now.st_ino != last.st_ino ? "yes" : "no", "yes");
    const std::string head = read(file);
    check("says first what it is", std::to_string(head.find("DON'T SHARE IT") != std::string::npos && head.find('\n') == head.size() - 1), "1");
    std::string again = at;   // as its module is called when it was built again meanwhile
    again.insert(again.find(".js:") + 3, "?reload=12");
    log.write("error", "x: TypeError: made up\n    at go (" + at + ")\n    at go (" + again + ")\n    at user plugin 2 of 2:1:1\n    at js/cinder.js:9:9");
    check("one entry, its places in the source, the rest as it is", read(file).substr(head.size()),
          "error x: TypeError: made up\n      at go (" + name + ":" + line + ")\n      at go (" + name + ":" + line + ")\n      at user plugin 2 of 2:1:1\n      at js/cinder.js:9:9\n");
    check("only for this user", std::to_string((int)fs::status(file).permissions()), std::to_string(0600));
    log.write("log", "plugins/" + std::string(1000000, 'a'));   // a text of a plugin's: not the end of Discord
    check("a long text is all there", std::to_string(read(file).size() > 1000000), "1");
    for (int i = 0; i < 50; i++) log.write("log", std::string(100000, 'x'));
    check("not without an end", fs::file_size(file) < DevLog::kMaxBytes + 100 ? "yes" : "no", "yes");

    const fs::path mine = dir / "letter.txt", link = dir / "link.log", hard = dir / "hard.log";
    { std::ofstream(mine) << "my own"; }
    fs::create_symlink(mine, link);
    fs::create_hard_link(mine, hard);
    for (const fs::path& p : {link, hard}) check(p.c_str(), DevLog().open(p, "") && fs::is_regular_file(fs::symlink_status(p)) && fs::hard_link_count(p) == 1 ? "its own" : "not", "its own");
    check("not in place of a folder", DevLog().open(dir, "") ? "opened" : "refused", "refused");
    check("somebody's file stays", read(mine), "my own");
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
