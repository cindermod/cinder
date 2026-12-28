// ui/themes.cpp reading the themes folder, without Phoenix: whatever is in a file there, the others are listed and used,
// and nothing throws. Built and run by test/theme_files_test.sh.
#include "ui/themes.cpp"
#include "zip_fixture.h"
#include <cstdarg>
#include <cstdio>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

namespace fs = std::filesystem;

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_log += std::string(buf) + "\n";
}
// What themes.cpp takes from the rest of Cinder.
static std::wstring g_dir;
static nlohmann::json g_enabled = nlohmann::json::array();
std::wstring native_page_cinder_dir() { return g_dir; }
void native_page_request_redraw() {}
static int g_applied = 0;
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { g_applied++; return true; }
static std::vector<std::thread> g_threads;
void plat::start_thread(size_t, std::function<void()> fn) { g_threads.emplace_back(std::move(fn)); }
static int g_unlocked = 0;     // the list of themes that are on was read while g_mu was free
nlohmann::json cinder_setting(const char*, const char*) {
    std::thread([] { if (g_mu.try_lock()) { g_mu.unlock(); g_unlocked++; } }).join();
    return g_enabled;
}
bool cinder_setting_set(const char*, const char*, const nlohmann::json& v) { g_enabled = v; return true; }
// The library: two themes that come with Cinder (one has the name of a file in the folder) and what else is in there.
#define TEXT(path, text) {path, text, sizeof text - 1}
extern const EmbeddedJs cinder_js_files[] = {
    TEXT("js/cinder.js", "1;"),
    TEXT("themes/Good.JSON", R"({"name": "Not this one", "base": "dark", "colors": {"text-default": "#abcdef"}})"),
    TEXT("themes/a first.json", R"({"name": "A first one", "themes": [{"base": "light", "colors": {"text-default": "#0a0b0c"}}]})"),
    TEXT("themes/b second.css", ":root { --chat-background: #0d0e0f; }"),
    {nullptr, nullptr, 0}};
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
int64_t cinder_field_opt(const char*, int64_t baseline) { return baseline; }
MH_STATUS cinder_enable_hook(void*) { return MH_OK; }
extern "C" {
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
}

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    char made[] = "/tmp/cinder-theme-files-test.XXXXXX";
    if (!mkdtemp(made)) return 2;
    const fs::path root = fs::path(made) / "J\xc3\xb6rg \xe6\x97\xa5\xe6\x9c\xac", dir = root / "themes";   // (letters outside ASCII and Latin-1)
    fs::create_directories(dir);
    g_dir = cinder_wide(root.native());
    g_tokens = {"chat-background", "text-default"};
    g_dark = {0x111111ff, 0xeeeeeeff};
    for (size_t i = 0; i < g_tokens.size(); i++) g_token_idx[g_tokens[i]] = (int)i;
    {
        ThemeInfo info;
        Compiled compiled;
        load_json(R"({"format":1,"name":"Dawn","colors":{"text-default":"#ffa040"}})", info, compiled, true);
        CHECK(info.name == "Dawn" && info.colours == 1 && info.notes.empty());
        ThemeInfo future, no_name, extra;
        load_json(R"({"format":2,"name":"Later","colors":{"text-default":"#ffa040"}})", future, compiled, true);
        CHECK(future.colours == 0 && !future.notes.empty());
        load_json(R"({"colors":{"text-default":"#ffa040"}})", no_name, compiled, true);
        CHECK(no_name.colours == 0 && !no_name.notes.empty());
        load_json(R"({"name":"Dawn","icons":{"home":"icons/home.png"}})", extra, compiled, true);
        CHECK(extra.name == "Dawn" && !extra.notes.empty());
    }
    auto put = [&](const std::string& name, const std::string& text) { std::ofstream(dir / name, std::ios::binary) << text; };

    put("good.json", "\xEF\xBB\xBF{\"name\": \"Good\", /* a comment */ \"base\": \"dark\", \"colors\": {\"text-default\": \"#102030\"}}");
    put("good.css", "/**\n * @name Good CSS\n */\n:root { --text-default: rgb(1, 2, 3); }");
    put("K\xc3\xb6ln \xe4\xb8\xad.css", ":root { --text-default: #fff; }");
    put("id is a number.json", R"({"id": 5, "base": ["dark"], "name": 7, "colors": {"text-default": "#fff", "chat-background": 3}})");
    put("types.json", R"({"themes": [null, 3, "a", [], {"colors": []}, {"base": {}, "colors": {"text-default": null}}]})");
    put("list.json", "[1, 2]");
    put("empty.json", "");
    put("empty.css", "");
    put("cut.json", "{\"colors\": {\"text-default\": \"#fff");
    put("cut.css", ":root { --text-default: var(--a");
    put("zeros.json", std::string(5000, '\0'));
    put("random.css", "\xff\xfe\x00:{}{}}};--;var(var(var(" + std::string("\0{", 2));
    put("deep.json", std::string(300000, '['));
    put("deeper.json", "{\"colors\": " + std::string(200000, '[') + std::string(200000, ']') + "}");
    put("deep behind a comment.json", "{/* 6\" wide */ \"colors\": " + std::string(200000, '[') + std::string(200000, ']') + "}");
    put("round.css", ":root { --a: var(--b); --b: var(--a); --text-default: var(--a); }");
    std::string much = ":root { --a: " + std::string(200000, 'x') + ";";
    for (int i = 0; i < 5000; i++) much += "--text-default: var(--a) var(--a) var(--a) var(--a);";
    put("much.css", much + "}");
    put("large.css", std::string((4 << 20) + 1, ' '));
    put("\xff\xfe.css", ":root { --text-default: #fff; }");
    put("not a theme.txt", "x");
    fs::create_directory(dir / "Dusk");
    put("Dusk/theme.json", R"({"name":"Dusk","base":"midnight","colors":{"text-default":"#ff4455"}})");
    put("dawn.ctheme", zip_fixture::zip({{"theme.json", R"({"name":"Dawn","colors":{"text-default":"#ffa040"}})"}}));
    fs::create_directory(dir / "folder.json");
    fs::create_symlink("nowhere", dir / "gone.css");
    CHECK(mkfifo((dir / "pipe.css").c_str(), 0600) == 0);
    g_enabled = {"good.json", 5, nullptr, "deep.json", "id is a number.json"};

    load_all();     // (a pipe that was opened, or a fault, ends this test by the time limit or a signal)
    std::map<std::string, ThemeInfo> by;
    for (const auto& t : themes_list()) by[t.file] = t;
    auto note = [&](const char* file, const char* text) {
        for (const auto& n : by[file].notes) if (n == text) return true;
        return false;
    };
    for (const auto& [file, t] : by) printf("%s: %d colours%s%s\n", file.c_str(), t.colours, t.notes.empty() ? "" : ", ", t.notes.empty() ? "" : t.notes[0].c_str());
    // The themes that come with Cinder: after the person's own, off, and none where the person has a file with that name.
    const std::vector<ThemeInfo> all = themes_list();
    CHECK(all.size() == 24 && !all[21].ours && all[22].ours && all[23].ours);
    CHECK(all[22].file == "a first.json" && all[22].name == "A first one" && all[22].only == 1 && !all[22].enabled);
    CHECK(all[23].file == "b second.css" && all[23].name == "b second" && all[23].only == -1 && !all[23].enabled);
    CHECK(!by.count("Good.JSON") && !by["good.json"].ours && by["good.json"].only == 0);
    by.erase("a first.json");
    by.erase("b second.css");
    CHECK(by.size() == 22);     // every .json, .css and .ctheme but a folder and the one whose name is no text
    CHECK(by.at("Dusk/theme.json").name == "Dusk" && by.at("Dusk/theme.json").colours == 1 && !by.at("Dusk/theme.json").enabled);
    CHECK(by.at("dawn.ctheme").name == "Dawn" && by.at("dawn.ctheme").colours == 1 && !by.at("dawn.ctheme").enabled);
    CHECK(by["good.json"].enabled && by["good.json"].name == "Good" && by["good.json"].colours == 1 && by["good.json"].notes.empty());
    CHECK(by["good.css"].name == "Good CSS" && by["good.css"].colours == 1 && !by["good.css"].enabled);
    CHECK(by["id is a number.json"].name == "id is a number" && by["id is a number.json"].colours == 1);
    CHECK(by["K\xc3\xb6ln \xe4\xb8\xad.css"].colours == 1 && by["K\xc3\xb6ln \xe4\xb8\xad.css"].notes.empty());
    for (const char* f : {"list.json", "empty.json", "cut.json", "zeros.json", "deep.json", "deeper.json", "deep behind a comment.json"}) CHECK(note(f, "not valid JSON"));
    for (const char* f : {"gone.css", "pipe.css"}) CHECK(note(f, "not a file"));
    CHECK(note("large.css", "larger than 4 MB, not read"));
    CHECK(g_log.find("a file was left out, as its name isn't valid text") != std::string::npos);
    CHECK(g_file_over[0].size() == 2 && g_file_over[1].empty());    // good.json's colour and the one with a number as its id
    for (const auto& [file, t] : by)
        CHECK(g_log.find(file) == std::string::npos);   // a theme's name is somebody's own text

    // A theme is turned on or off (Discord's UI thread does that) from what was read, whatever is in the folder by now.
    fs::remove(dir / "good.css");
    themes_set_enabled("good.css", true);
    themes_set_enabled("good.json", false);
    by.clear();
    for (const auto& t : themes_list()) by[t.file] = t;
    CHECK(by.size() == 24 && by["good.css"].enabled && !by["good.json"].enabled);
    CHECK(g_file_over[1].size() == 1 && g_file_over[1][0].second == 0x010203ff);
    // One of Cinder's is turned on like any other, and nothing is written to the folder for it.
    themes_set_enabled("a first.json", true);
    CHECK(g_file_over[1].size() == 2 && g_file_over[1][1].second == 0x0a0b0cff && g_enabled.dump().find("\"cinder/a first.json\"") != std::string::npos);
    CHECK(!fs::exists(dir / "a first.json"));
    // Reload Themes reads it again, on a thread of its own, and then has Discord's windows drawn anew
    // (whose switch may be used meanwhile: the list of what is on is read and used in one go)
    themes_set_enabled("dawn.ctheme", true);
    CHECK(!g_file_over[0].empty() && g_file_over[0].back().second == 0xffa040ff);
    const std::string day = R"({"format":1,"name":"Day","colors":{"text-default":"#ee8844"},)"
        R"("icons":{"home":"icons/home.png"},"sounds":{"message":"sounds/message.wav"}})";
    put("dawn.ctheme", zip_fixture::zip({{"theme.json", day}, {"icons/home.png", "unused"}, {"sounds/message.wav", "unused"}}));
    themes_set_enabled("Dusk/theme.json", true);
    CHECK(!g_file_over[2].empty() && g_file_over[2].back().second == 0xff4455ff);
    put("Dusk/theme.json", R"({"name":"Dusk","base":"midnight","colors":{"text-default":"#ffaa77"}})");
    g_ready = true;
    g_unlocked = 0;
    themes_reload();
    CHECK(g_threads.size() == 1);
    for (auto& t : g_threads) t.join();
    CHECK(g_unlocked == 0);
    by.clear();
    for (const auto& t : themes_list()) by[t.file] = t;
    CHECK(by.size() == 23 && !by.count("good.css") && by["a first.json"].enabled && g_file_over[1].size() == 1 && g_applied == 1);

    CHECK(by.at("Dusk/theme.json").enabled);
    CHECK(!g_file_over[2].empty() && g_file_over[2].back().second == 0xffaa77ff);
    CHECK(by.at("dawn.ctheme").name == "Day" && by.at("dawn.ctheme").enabled);
    CHECK(by.at("dawn.ctheme").colours == 1);
    CHECK(note("dawn.ctheme", "only the shared colours of this theme are supported"));
    CHECK(!g_file_over[0].empty() && g_file_over[0].back().second == 0xee8844ff);

    // Moving both themes out restores the earlier dark theme, including on midnight.
    fs::rename(dir / "Dusk", root / "Dusk");
    fs::rename(dir / "dawn.ctheme", root / "dawn.ctheme");
    g_threads.clear();
    themes_reload();
    CHECK(g_threads.size() == 1);
    for (auto& t : g_threads) t.join();
    by.clear();
    for (const auto& t : themes_list()) by[t.file] = t;
    CHECK(by.size() == 21 && !by.count("Dusk/theme.json") && !by.count("dawn.ctheme") && g_applied == 2);
    for (int base : {0, 2, 3}) CHECK(g_file_over[base].size() == 1 && g_file_over[base][0].second == 0xffffffffu);
    CHECK(g_file_over[1].size() == 1 && g_file_over[1][0].second == 0x0a0b0cff);
    // A file of the person's own with that name (in other letters here) takes its place, and is on as that was.
    put("A First.json", R"({"name": "Mine", "base": "light", "colors": {"text-default": "#102030"}})");
    load_all();
    by.clear();
    for (const auto& t : themes_list()) by[t.file] = t;
    CHECK(by.size() == 21 && by["A First.json"].name == "Mine" && !by["A First.json"].ours && by["A First.json"].enabled);
    CHECK(g_file_over[1].size() == 1 && g_file_over[1][0].second == 0x102030ff);
    // Off again and on again: now it is the file that is on. Deleted, it leaves none of Cinder's on.
    auto first = [&] { for (const auto& t : themes_list()) if (t.name == (fs::exists(dir / "A First.json") ? "Mine" : "A first one")) return t; return ThemeInfo{}; };
    themes_set_enabled("A First.json", false);
    CHECK(!first().enabled && g_file_over[1].empty() && g_enabled.dump().find("first") == std::string::npos);
    themes_set_enabled("A First.json", true);
    CHECK(first().enabled && g_enabled.dump().find("cinder/") == std::string::npos);
    fs::remove(dir / "A First.json");
    load_all();
    CHECK(first().ours && !first().enabled && g_file_over[1].empty());

    // Which of the four base themes (dark, light, midnight, darker) a rule of a .css file colours, by its selectors.
    for (auto [selector, bases] : std::vector<std::pair<std::string, std::string>>{
             {":root", "1111"}, {"html", "1111"}, {".visual-refresh", "1111"}, {".theme-light", "0100"}, {".theme-midnight", "0010"},
             {".theme-darker", "0001"}, {".theme-dark", "1011"}, {".visual-refresh.theme-dark", "1011"}, {":root.theme-light", "0100"},
             {".theme-dark:not(.theme-midnight)", "1011"}, {".chat", "0000"}, {"body .chat", "0000"},
             // each selector of a list counts, whatever the others are
             {".theme-dark, .theme-darker", "1011"}, {".theme-darker,.theme-dark", "1011"}, {".theme-dark, .theme-light", "1111"},
             {":root, .theme-dark, .theme-midnight, .theme-darker, .theme-light", "1111"}, {":root, .theme-light", "1111"},
             {"html,\n body", "1111"}, {".theme-light, .theme-darker", "0101"}, {".chat, .theme-light", "0100"}, {".chat, .list", "0000"}}) {
        ThemeInfo info;
        Compiled c;
        load_css(selector + " { --text-default: #102030; }", info, c);
        std::string got;
        for (const auto& over : c.over) got += over.empty() ? '0' : '1';
        if (got != bases) printf("\"%s\" colours %s, not %s\n", selector.c_str(), got.c_str(), bases.c_str());
        CHECK(got == bases);
    }

    fs::remove_all(root);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
