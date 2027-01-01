// ui/themes.cpp reading the themes folder, without Phoenix: whatever is in a file there, the others are listed and used,
// and nothing throws. Built and run by test/theme_files_test.sh.
#include "ui/themes.cpp"
#include "png_fixture.h"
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
nlohmann::json g_quiet;     // themeSoundsOff
nlohmann::json cinder_setting(const char*, const char* key) {
    if (!strcmp(key, "themeSoundsOff")) return g_quiet;
    std::thread([] { if (g_mu.try_lock()) { g_mu.unlock(); g_unlocked++; } }).join();
    return g_enabled;
}
bool cinder_setting_set(const char*, const char* key, const nlohmann::json& v) { (!strcmp(key, "themeSoundsOff") ? g_quiet : g_enabled) = v; return true; }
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

int main(int argc, char** argv) {      // the example theme of tools/example-theme.py, as a .ctheme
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
        load_json(R"({"name":"Dawn","pages":{"home":{}}})", extra, compiled, true);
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

    const auto original = themes_list();
    const auto revision = original.empty() ? 0 : original.front().revision;
    CHECK(revision && theme_for_switch(original, revision, 0));
    CHECK(!theme_for_switch(original, revision, original.size()));
    CHECK(!theme_for_switch(original, 0, 0));
    // Switching themes keeps the list valid. A folder reload can change every index.
    fs::remove(dir / "good.css");
    themes_set_enabled("good.css", true);
    themes_set_enabled("good.json", false);
    by.clear();
    for (const auto& t : themes_list()) by[t.file] = t;
    CHECK(theme_for_switch(themes_list(), revision, 0));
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
    const auto refreshed = themes_list();
    CHECK(!theme_for_switch(refreshed, revision, 0));
    CHECK(!refreshed.empty() && theme_for_switch(refreshed, refreshed.front().revision, 0) == &refreshed.front());
    CHECK(by.size() == 23 && !by.count("good.css") && by["a first.json"].enabled && g_file_over[1].size() == 1 && g_applied == 1);

    CHECK(by.at("Dusk/theme.json").enabled);
    CHECK(!g_file_over[2].empty() && g_file_over[2].back().second == 0xffaa77ff);
    CHECK(by.at("dawn.ctheme").name == "Day" && by.at("dawn.ctheme").enabled);
    CHECK(by.at("dawn.ctheme").colours == 1);
    CHECK(note("dawn.ctheme", "icon \"home\" left out: not a PNG picture") && by.at("dawn.ctheme").icons == 0);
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

    // Pictures of a theme, from a folder and from a zip: the theme that was turned on last wins for each of them, a broken
    // or hostile one leaves the others, and with every theme off there is none.
    {
        static theme_assets::Media now;
        static int told = 0;
        themes_on_media([](const theme_assets::Media& m) { now = m; told++; CHECK(g_mu.try_lock()); g_mu.unlock(); });
        CHECK(told == 1 && now.icon_count() == 0);
        const std::string red = png_fixture::png(32, 32, "\xff\x01\x01\xff"), blue = png_fixture::png(32, 32, "\x01\x01\xff\xff");
        const std::string text = R"({"name":"Icons","icons":{"home":"icons/a.png","taskbar":"icons/a.png","tray":"icons/b.png","badge":"icons/gone.png"}})";
        std::vector<zip_fixture::File> files{{"theme.json", text}, {"icons/a.png", blue}, {"icons/b.png", blue}};
        files[2].crc = 1, files[2].own_crc = true;       // damaged, and read before a.png or after it
        put("zip.ctheme", zip_fixture::zip(files));
        fs::create_directories(dir / "Folder" / "icons");
        put("Folder/theme.json", text);
        put("Folder/icons/a.png", red);
        put("Folder/icons/b.png", red);
        fs::create_symlink("b.png", dir / "Folder/icons/gone.png");
        load_all();
        by.clear();
        for (const auto& t : themes_list()) by[t.file] = t;
        CHECK(by["Folder/theme.json"].icons == 3 && note("Folder/theme.json", "icon \"badge\" left out: a link, not a file"));
        CHECK(by["zip.ctheme"].icons == 2 && note("zip.ctheme", "icon \"tray\" left out: damaged in the zip") && note("zip.ctheme", "icon \"badge\" left out: the file isn't there"));
        CHECK(by["zip.ctheme"].home && by["Folder/theme.json"].home && !by["zip.ctheme"].tray && by["Folder/theme.json"].tray && by["zip.ctheme"].taskbar);
        CHECK(now.icon_count() == 0);                    // neither is on
        themes_set_enabled("Folder/theme.json", true);
        CHECK(now.icon_count() == 3 && now.icons[theme_assets::HOME] == now.icons[theme_assets::TASKBAR] && now.icons[theme_assets::TASKBAR]->rgba[0] == 0xff);
        themes_set_enabled("zip.ctheme", true);
        CHECK(now.icon_count() == 3 && now.icons[theme_assets::HOME] == now.icons[theme_assets::TASKBAR] && now.icons[theme_assets::TASKBAR]->rgba[0] == 1 && now.icons[theme_assets::TRAY]->rgba[0] == 0xff);
        themes_set_enabled("zip.ctheme", false);
        CHECK(now.icons[theme_assets::TASKBAR]->rgba[0] == 0xff);
        themes_set_enabled("Folder/theme.json", false);
        CHECK(now.icon_count() == 0 && told == 6);

        // Sounds, and the switch for them on the theme's card: it is for this theme only, and it is remembered
        const std::string wav = std::string("RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x04\0\0\0abcd", 48);
        put("loud.ctheme", zip_fixture::zip({{"theme.json", R"({"name":"Loud","icons":{"taskbar":"icons/a.png"},"sounds":{"message":"sounds/a.wav","ring":"sounds/a.wav","mute":"sounds/no.wav"}})"},
                                             {"icons/a.png", blue}, {"sounds/a.wav", wav}}));
        put("second.ctheme", zip_fixture::zip({{"theme.json", R"({"name":"Second","sounds":{"message":"sounds/b.wav"}})"}, {"sounds/b.wav", wav}}));
        load_all();
        auto theme = [](const char* file) { for (const auto& t : themes_list()) if (t.file == file) return t; return ThemeInfo{}; };
        CHECK(theme("loud.ctheme").sounds == 2 && theme("loud.ctheme").sounds_on && theme("loud.ctheme").icons == 1 && theme("second.ctheme").sounds == 1);
        CHECK(now.sound_count() == 0);
        themes_set_enabled("loud.ctheme", true);
        CHECK(now.sound_count() == 2 && now.icon_count() == 1);
        themes_set_sounds("loud.ctheme", false);
        CHECK(now.sound_count() == 0 && now.icon_count() == 1 && !theme("loud.ctheme").sounds_on && theme("loud.ctheme").enabled);
        themes_set_enabled("second.ctheme", true);
        CHECK(now.sound_count() == 1);
        load_all();
        CHECK(now.sound_count() == 1 && !theme("loud.ctheme").sounds_on && theme("second.ctheme").sounds_on);
        themes_set_sounds("loud.ctheme", true);
        CHECK(now.sound_count() == 2);
        themes_set_enabled("loud.ctheme", false);
        themes_set_enabled("second.ctheme", false);
        CHECK(now.sound_count() == 0);

        // and a boost character: a link isn't followed, Discord gets one that was written anew
        {
            const std::string art = R"({"fr":30,"ip":0,"op":60,"w":100,"h":100,"nm":"not for Discord","layers":[{"ty":4,"ip":0,"op":60,"ks":{},"shapes":[{"ty":"el","s":{"a":0,"k":[9,9]}},{"ty":"fl","c":{"a":0,"k":[1,0,0]}}]}]})";
            put("peek.ctheme", zip_fixture::zip({{"theme.json", R"({"name":"Peek","boost":{"character":"art/a.json","row":"art/b.json"}})"}, {"art/a.json", art}, {"art/b.json", "{}"}}));
            fs::create_directories(dir / "Linked/art");
            put("Linked/theme.json", R"({"name":"Linked","boost":"art/a.json"})");
            put("Linked/art/real.json", art);
            fs::create_symlink("real.json", dir / "Linked/art/a.json");
            load_all();
            CHECK(theme("peek.ctheme").peek && !theme("peek.ctheme").boost_row && !theme("Linked/theme.json").peek && !theme("loud.ctheme").peek);
            themes_set_enabled("peek.ctheme", true);
            CHECK(now.boost.peeks() && !now.boost.row && now.boost.corner[0]->find("not for Discord") == std::string::npos);
            themes_set_enabled("peek.ctheme", false);
            CHECK(!now.boost.any());
        }

        // and pictures behind pages: a page may have one and no colour, and what is found out later about it goes on the card
        {
            static theme_pages::Pages pages{};
            const int could = theme_pages::g_can;
            theme_pages::g_can = theme_pages::kDone, theme_pages::g_can_pictures = true;
            themes_on_pages([](const theme_pages::Pages& p) { pages = p; });
            put("behind.ctheme", zip_fixture::zip({{"theme.json", R"({"name":"Behind","pages":{"settings":{"image":"assets/a.png"},"friends":{"background":"#102030","image":"assets/gone.png"}}})"}, {"assets/a.png", blue}}));
            put("plain.json", R"({"name":"Plain","pages":{"settings":{"image":"assets/a.png"}}})");
            load_all();
            by.clear();
            for (const auto& t : themes_list()) by[t.file] = t;
            CHECK(theme("behind.ctheme").colours == 2 && note("behind.ctheme", "the picture of friends can't be used: the file isn't there"));
            CHECK(theme("plain.json").colours == 0 && theme("plain.json").notes.size() == 1);
            // (a page's background is for the light and the dark theme: such a theme isn't for one of them alone)
            put("one side.ctheme", zip_fixture::zip({{"theme.json", R"({"name":"One side","base":"dark","colors":{"text-default":"#ffa040"}})"}}));
            put("one side and a page.json", R"({"name":"Both","base":"dark","colors":{"text-default":"#ffa040"},"pages":{"friends":{"background":"#102030"}}})");
            load_all();
            CHECK(theme("one side.ctheme").only == 0 && theme("one side and a page.json").only == -1);
            fs::remove(dir / "one side.ctheme"), fs::remove(dir / "one side and a page.json");
            load_all();
            themes_set_enabled("behind.ctheme", true);
            CHECK(pages[theme_pages::SETTINGS].picture && !pages[theme_pages::SETTINGS].set() && pages[theme_pages::SETTINGS].picture->w == 32);
            CHECK(pages[theme_pages::FRIENDS].from == 0x102030ff && !pages[theme_pages::FRIENDS].picture);
            const auto file = pages[theme_pages::SETTINGS].picture->file;
            const int applied = g_applied;
            themes_page_picture(file, "");
            CHECK(g_applied == applied + 1);
            for (int i = 0; i < 2; i++) themes_page_picture(file, "a broken picture");
            CHECK(theme("behind.ctheme").notes.size() == 2 && theme("behind.ctheme").notes[1] == "the picture of settings can't be used: a broken picture");
            themes_set_enabled("behind.ctheme", false);
            CHECK(theme("behind.ctheme").notes.size() == 2 && pages == theme_pages::Pages{});
            theme_pages::g_can = could, theme_pages::g_can_pictures = false;
            fs::remove(dir / "behind.ctheme"), fs::remove(dir / "plain.json");
            load_all();

            // The example theme: everything in it is used, and Cinder has nothing to say about it.
            CHECK(argc == 2);
            if (argc == 2) {
                const auto names = g_tokens;
                const auto index = g_token_idx;
                const auto dark = g_dark;
                for (const char* name : {"background-base-lowest", "background-base-lower", "background-brand", "text-muted", "text-link"}) {
                    g_token_idx[name] = (int)g_tokens.size();
                    g_tokens.push_back(name), g_dark.push_back(0x5865f2ff);
                }
                theme_pages::g_can = theme_pages::kDone, theme_pages::g_can_pictures = true;
                fs::copy_file(argv[1], dir / "Embers.ctheme");
                load_all();
                const ThemeInfo embers = theme("Embers.ctheme");
                for (const std::string& n : embers.notes) printf("Embers: %s\n", n.c_str());
                CHECK(embers.name == "Embers" && embers.notes.empty() && embers.colours == 6 + 3);
                CHECK(embers.icons == 9 && embers.home && embers.tray && embers.sounds == 10 && embers.peek && embers.boost_row);
                themes_set_enabled("Embers.ctheme", true);
                const auto &login = pages[theme_pages::LOGIN], &settings = pages[theme_pages::SETTINGS], &friends = pages[theme_pages::FRIENDS];
                CHECK(login.gradient() && !login.picture && settings.set() && !settings.gradient() && !settings.picture && friends.set() && friends.picture);
                themes_set_enabled("Embers.ctheme", false);
                theme_pages::g_can = could, theme_pages::g_can_pictures = false;
                fs::remove(dir / "Embers.ctheme");
                g_tokens = names, g_token_idx = index, g_dark = dark;
                load_all();
            }
        }
    }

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

    // A colour that Discord draws with for the length of one call: a theme that changes meanwhile finds the table as it was.
    {
        uint32_t table[2] = {0x101010ff, 0x202020ff};
        g_ready = true, g_sure = 1;
        g_screen = table;
        g_over[0] = {{0, 0xaa0000ff}};
        CHECK(patch_table(table, 0) && table[0] == 0xaa0000ff);
        {
            ThemesDrawWith page("chat-background", 0x123456ff), again("text-default", 0x123456ff), none("no-such-colour", 0x123456ff);
            CHECK(table[0] == 0x123456ff && table[1] == 0x202020ff);
            std::lock_guard<std::mutex> lk(g_mu);
            g_over[0] = {{0, 0x00bb00ff}};
            CHECK(patch_table(table, 0) && table[0] == 0x123456ff);
        }
        CHECK(table[0] == 0x00bb00ff);
        g_over[0].clear();
        CHECK(patch_table(table, 0) && table[0] == 0x101010ff && table[1] == 0x202020ff);
        { ThemesDrawWith nothing("chat-background", 0); CHECK(table[0] == 0x101010ff); }
        g_tables.clear();
        g_screen = nullptr, g_sure = 0, g_ready = false;
    }

    // Pages with a background of their own: for each page the theme that was turned on last, and nothing in safe mode or when off.
    {
        static theme_pages::Pages now;
        themes_on_pages([](const theme_pages::Pages& p) {
            CHECK(g_mu.try_lock());     // nothing of this file is held
            g_mu.unlock();
            now = p;
        });
        theme_pages::g_can = theme_pages::kDone;
        ThemeFile a, b;
        for (auto [t, colour] : {std::pair{&a, "#102030"}, std::pair{&b, "#405060"}}) {
            load_json(std::string(R"({"name":"One","pages":{"login":{"background":")") + colour + "\"}}}", t->info, t->c, true);
            CHECK(t->info.colours == 1 && t->info.notes.empty());
            t->info.file = colour;
        }
        const auto files = g_files;
        const auto enabled = g_enabled;
        g_enabled = nlohmann::json::array();
        g_files = {a, b};
        g_ready = true;
        themes_set_enabled("#405060", true);
        CHECK(now[theme_pages::LOGIN].from == 0x405060ff);
        themes_set_enabled("#102030", true);
        CHECK(now[theme_pages::LOGIN].from == 0x102030ff);
        g_safe_mode = SafeMode::Asked;
        choose();
        CHECK(!now[theme_pages::LOGIN].set());
        g_safe_mode = SafeMode::Off;
        themes_set_enabled("#102030", false);
        CHECK(now[theme_pages::LOGIN].from == 0x405060ff);
        themes_set_enabled("#405060", false);
        CHECK(!now[theme_pages::LOGIN].set());
        theme_pages::g_can = 0;
        g_files = files;
        g_enabled = enabled;
        g_on_pages = nullptr;
    }

    // Whether one of Nitro's colour themes is on.
    {
        alignas(8) static uint8_t theme[0xc0];
        auto with = [&](uint64_t tag, uint8_t gradient) {
            *(uint64_t*)(theme + 0x10) = tag, theme[0xa0] = gradient;
            return themes_under_gradient(theme);
        };
        g_fn[T_CURRENT] = (uint8_t*)(Current)[](void*) { return (uint8_t*)theme; };
        const bool ready = g_ready;
        g_ready = false;
        CHECK(!with(2, 0));              // themes don't work here
        g_ready = true;
        CHECK(with(2, 0) && with(1, 1) && !with(2, 2));
        CHECK(!with(0, 0));              // Discord's own table: no gradient, whatever is there
        CHECK(!themes_under_gradient(nullptr));
        g_ready = ready;
        g_fn[T_CURRENT] = nullptr;
    }

    // The large backgrounds a theme forgot get the colour of the nearest one it has; what somebody set stays as it is.
    g_tokens = {"app-frame-background", "background-base-low", "background-base-lower", "background-base-lowest", "chat-background", "text-default"};
    g_token_idx.clear();
    for (size_t i = 0; i < g_tokens.size(); i++) g_token_idx[g_tokens[i]] = (int)i;
    g_plugin_over.clear();
    // What a table that is all 1 has for each of them with these theme files' colours in it (0 in `mine`: not set).
    auto shown = [&](int base, std::vector<uint32_t> mine) {
        for (auto& over : g_file_over) over.clear();
        for (size_t i = 0; i < mine.size(); i++) if (mine[i]) g_file_over[base].emplace_back((int)i, mine[i]);
        compose();
        std::vector<uint32_t> t(g_tokens.size(), 1);
        for (auto& [i, rgba] : g_over[base]) t[(size_t)i] = rgba;
        return t;
    };
    using Row = std::vector<uint32_t>;
    constexpr uint32_t A = 0x0a0a0aff, B = 0x0b0b0bff, C = 0x0c0c0cff, D = 0x0d0d0dff, E = 0x0e0e0eff, T = 0xeeeeeeff;
    for (int base = 0; base < kBases; base++) {
        CHECK((shown(base, {A, 0, C, D, E, T}) == Row{A, C, C, D, E, T}));    // the page beside the settings menu
        CHECK((shown(base, {A, B, C, D, E, T}) == Row{A, B, C, D, E, T}));    // nothing forgotten
        CHECK((shown(base, {0, 0, 0, D, E, 0}) == Row{D, E, E, D, E, 1}));    // the nearest, and the text stays Discord's
        CHECK((shown(base, {0, 0, 0, D, 0, T}) == Row{1, 1, 1, D, 1, T}));    // one place only: it means that place
        CHECK((shown(base, {0, 0, 0, 0, E, T}) == Row{1, 1, E, 1, E, T}));    // the chat: Discord draws it with background-base-lower
        CHECK((shown(base, {0, 0, 0, 0, 0x0e0e0e80, T}) == Row{1, 1, 1, 1, 0x0e0e0e80, T}));
        CHECK((shown(base, {0, 0, 0, 0, 0, T}) == Row{1, 1, 1, 1, 1, T}));
        CHECK((shown(base, {A, 0, 0x0c0c0c80, 0, 0, 0}) == Row{A, A, 0x0c0c0c80, A, A, 1}));   // one to see through isn't copied
        for (int other = 0; other < kBases; other++) if (other != base) CHECK(g_over[other].empty());
    }
    g_plugin_over["a"][0] = {{1, B}};
    CHECK((shown(0, {A, 0, C, D, E, T}) == Row{A, B, C, D, E, T}));           // a plugin's colour goes before a filled one
    // ClientTheme with a theme file, in darker: the file's colours, then the plugin's own ones for darker, then what was filled in.
    g_plugin_over["a"][0] = {{1, B}, {3, B}, {5, B}};
    g_plugin_over["a"][2] = {{1, E}, {3, E}};
    CHECK((shown(3, {A, 0, C, D, 0, 0}) == Row{A, E, C, D, C, 1}));           // (none of its dark ones, as the text's)
    CHECK((shown(2, {A, 0, C, D, 0, 0}) == Row{A, B, C, D, C, B}));           // midnight: its dark ones
    CHECK((shown(3, {0, 0, 0, 0, 0, T}) == Row{1, E, 1, E, 1, T}));           // what a plugin leaves out isn't filled in
    g_plugin_over["a"][0] = {{2, B}};
    CHECK((shown(0, {0, 0, 0, 0, E, T}) == Row{1, 1, B, 1, E, T}));
    g_plugin_over.clear();
    g_token_idx.erase("background-base-low");                                 // a build without one of them
    CHECK((shown(0, {A, 0, 0, D, 0, 0}) == Row{A, 1, D, D, D, 1}));

    fs::remove_all(root);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
