// core/native_plugins.cpp: from a user plugin's folder with C++ to the start in which it runs: what its page says, the question,
// and when nothing may be loaded. Started in runtime/.
// argv[1]: a new, empty folder of the test's own, argv[2]: which start.
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <fstream>
#include <mutex>
#include <sstream>
#include <thread>
#ifndef _WIN32
#include <unistd.h>
#endif
#include "core/dev_files.h"
#include "core/plugin_start_notes.h"
#include "core/js_bundle.h"
#include "core/native_plugins.h"
#include "core/platform.h"
#include "core/plugins.h"
#include "core/user_native.h"
using namespace native_plugins;
namespace fs = std::filesystem;

// What is asked for here runs last, after the variables of all files are gone: a thread of core/native_plugins.cpp can still work
// then. It is registered before any of them is made, whatever order the linker has the files in.
static fs::path& g_last = *new fs::path;   // the folder of the plugins
static bool looks_at_exit();
static void at_exit() {
    atexit([] {
        if (g_last.empty()) return;   // (a wrong command line)
        const bool ok = looks_at_exit();
        printf(ok ? "ok   a look at the files while Discord closes\n" : "FAIL Discord closes: the look at the files has lost its data\n");   // (said either way: who reads the log sees that it ran)
        fflush(stdout);
        if (!ok) std::_Exit(1);
    });
}
#ifdef _MSC_VER
#pragma warning(disable : 4075)   // (a section of its own is what this is for)
#pragma init_seg(".CRT$XCM")      // this file's variables: after the C++ library's (.CRT$XCL), which must still be there then, before all others' (.CRT$XCU)
[[maybe_unused]] static const bool g_at_exit = (at_exit(), true);
#else
__attribute__((constructor(101))) static void before_all() { at_exit(); }
#endif
static std::string& g_log = *new std::string;   // (never destroyed, for the same reason; g_kept too)
static std::mutex& g_log_mu = *new std::mutex;
static std::string log_snapshot() {
    std::lock_guard<std::mutex> lk(g_log_mu);
    return g_log;
}
void vp_log(const char* fmt, ...) { char s[1024]; va_list a; va_start(a, fmt); vsnprintf(s, sizeof s, fmt, a); va_end(a); std::lock_guard<std::mutex> lk(g_log_mu); g_log += s; g_log += '\n'; }
#ifndef _WIN32
void cinder_exception_stopped(const void*) noexcept {}
#endif
static std::atomic<bool> g_dev{false}, g_native{false};
bool cinder_setting_bool(const char*, const char* key, bool) { return std::string(key) == "nativeCode" ? g_native : g_dev; }
// Observe just the last look. A compiler check or the one-minute crash timer can still be running.
struct ExitLook {
    bool changed = false, editor = false, expect_editor = false;
    std::atomic<bool> returned{false};
};
static ExitLook g_exit_look;
static thread_local bool g_starting_last = false;
static thread_local ExitLook* g_observed = nullptr;
static void on_change() {
    if (g_observed) g_observed->changed = !view("Last").text.empty();
}
namespace plat {
bool write_file_atomic(const fs::path& p, const std::string& s, int64_t*) { std::error_code ec; fs::create_directories(p.parent_path(), ec); std::ofstream f(p, std::ios::binary); f << s; f.close(); return !f.fail(); }
void start_thread(size_t, std::function<void()> fn) {
    if (!g_starting_last) {
        std::thread(std::move(fn)).detach();
        return;
    }
    std::thread([fn = std::move(fn)] {
        g_observed = &g_exit_look;
        fn();
        g_observed = nullptr;
        g_exit_look.returned = true;
    }).detach();
}
}
const CinderNativeApi* cinder_native_api() {
    static const CinderNativeApi a = [] {
        CinderNativeApi x{};
        x.size = sizeof x, x.version = CINDER_NATIVE_API;
        x.log = [](const char* s) { vp_log("%s", s); };
        return x;
    }();
    return &a;
}
// The headers as Cinder has them, only not packed as small: deflate's stored blocks.
static EmbeddedJs g_files[64] = {};
static std::vector<std::string>& g_kept = *new std::vector<std::string>;
static void bundle(const fs::path& runtime) {
    std::ifstream list(runtime / "native/headers.txt");
    int n = 0;
    g_kept.reserve(128);
    for (std::string line; std::getline(list, line) && n < 32;) {
        std::istringstream words(line);
        std::string path, from, text, z;
        if (line.empty() || line[0] == '#' || !(words >> path >> from) || !dev_files::read(runtime / from, text)) continue;
#ifdef _WIN32
        if (path == "linux/windows.h") continue;
#endif
        for (int i = 0; i < 4; i++) z += (char)(text.size() >> (8 * i));
        for (size_t at = 0; at < text.size(); at += 65535) {
            const size_t len = std::min<size_t>(65535, text.size() - at);
            z += (char)(at + len == text.size());
            for (const size_t v : {len, ~len}) z += (char)v, z += (char)(v >> 8);
            z += text.substr(at, len);
        }
        g_kept.push_back("native/" + path);
        const char* name = g_kept.back().c_str();
        g_kept.push_back(z);
        g_files[n++] = {name, g_kept.back().data(), g_kept.back().size()};
    }
}

static EmbeddedJs entry(int i) {   // (before main: so from the folder it is started in, runtime/)
    if (!g_files[0].path) bundle(".");
    return g_files[i];
}
#define FOUR(i) entry(i), entry(i + 1), entry(i + 2), entry(i + 3)
extern const EmbeddedJs cinder_js_files[] = {FOUR(0), FOUR(4), FOUR(8), FOUR(12), FOUR(16), FOUR(20), FOUR(24), FOUR(28), {}};

static int all = 0, bad = 0;
static void check(const char* what, bool ok) {
    all++;
    if (!ok) bad++, printf("FAIL %s\n     the page: %s\n     the log: %s\n", what, view("Mine").text.c_str(), log_snapshot().c_str());
}
// The core gives a compiler three minutes, and it can need two on a busy computer: a look for tools and a build fit in here.
template <class F> static bool wait(F f, int seconds = 300) {
    for (int i = 0; i < seconds * 20; i++) { if (f()) return true; std::this_thread::sleep_for(std::chrono::milliseconds(50)); }
    return false;
}
static bool says(const char* text) { return wait([&] { return view("Mine").text.find(text) != std::string::npos; }); }
static void save(const fs::path& p, const std::string& s) { std::error_code ec; fs::create_directories(p.parent_path(), ec); std::ofstream(p, std::ios::binary) << s; }

// A plugin that nobody has looked at before: there is only something about it once this look has gone through.
static bool looks_at_exit() {
    save(g_last / "Last" / "native.cpp", "int last;\n");
    if (!view("Last").text.empty()) return false;
    g_starting_last = true;
    look({{"Mine", {"MinePlugin"}, true}, {"Last", {"LastPlugin"}, true}});   // (with "Mine": the yes of one that is gone is forgotten)
    g_starting_last = false;
    // The map is updated before the callbacks. Read the observations only after this worker has returned.
    if (!wait([] { return g_exit_look.returned.load(); }, 60)) return false;
    return g_exit_look.changed && g_exit_look.editor == g_exit_look.expect_editor && !view("Last").text.empty();
}

int main(int argc, char** argv) {
    if (argc != 3) return 2;
    const fs::path plugins = fs::path(argv[1]) / "userplugins", file = plugins / "Mine" / "native.cpp", note = fs::path(argv[1]) / "plugin-builds" / "running.json";
    const std::string turn = argv[2];
    g_last = plugins;
    const std::string code = "#include \"core/plugins.h\"\nstatic NativeHelper two{\"MinePlugin\", \"two\", [](const nlohmann::json&) { return nlohmann::json(2); }, true};\n";
    const std::vector<Plugin> mine = {{"Mine", {"MinePlugin"}, true}};
    // The plugin's folder is elsewhere from now on, with other code, and a link to it is in its place. put_back() undoes all of it.
    const fs::path builds = note.parent_path(), kept = fs::path(argv[1]) / "kept", away = fs::path(argv[1]) / "away";
    auto make_link = [&] {
        fs::copy(builds, kept, fs::copy_options::recursive);
        fs::rename(plugins / "Mine", away);
        save(away / "native.cpp", code + "int other;\n");
        std::error_code no;
        fs::create_directory_symlink(away, plugins / "Mine", no);   // (not everybody may make one on Windows)
        return !no;
    };
    auto put_back = [&] {
        std::error_code ec;
        fs::remove(plugins / "Mine", ec);
        fs::rename(away, plugins / "Mine");
        save(file, code);
        fs::remove_all(builds, ec);
        fs::copy(kept, builds, fs::copy_options::recursive);
        fs::remove_all(kept, ec);
    };
    if (turn == "1") {
        save(file, code);
        static std::atomic<bool> editor{false};
        g_exit_look.expect_editor = true;
        init(plugins, false, on_change, [] {
            if (editor_tool().empty()) return;
            editor = true;
            if (g_observed) g_observed->editor = true;
        });
        start(mine);
        look(mine);
        ask("Mine");
        check("both switches off: said, no button, nothing asked", says("needs Development mode") && view("Mine").button.empty() && !answer("Mine", true));
        g_dev = true;
        ask("Mine");
        check("the second switch is off: said", says("turn on \"Native code (C++)\"") && !answer("Mine", true));
        check("a checked compiler alone leaves editor files alone", wait([] { return !checks().running; }) && checks().ready && !editor);
        g_native = true;
        look(mine);
        check("switching on prepares the editor before a build", wait([] { return editor.load(); }));
        check("both on: it can be built", says("isn't built yet") && view("Mine").button == "Build" && !view("Mine").asking);
        check("a yes that nobody asked for: nothing", !answer("Mine", true) && view("Mine").button == "Build");
        ask("Mine");
        const View q = view("Mine");
        check("the question: what it can do, and its files", q.asking && q.text.find("anything on your PC") != std::string::npos && q.text.find("native.cpp (" + std::to_string(code.size()) + " bytes)") != std::string::npos);
        check("no", !answer("Mine", false) && view("Mine").button == "Build" && !answer("Mine", true));
        ask("Mine");
        save(file, code + "int x = nothing;\n");
        look(mine);
        check("changed while it asks: the question is gone, and a yes to it is none", wait([] { return !view("Mine").asking; }) && !answer("Mine", true));
        const auto before = log_snapshot();
        check("nothing was built before the yes", before.find("is built") == std::string::npos && before.find("can't be built") == std::string::npos);
        ask("Mine");
        check("yes: it is built, and the page has the error", answer("Mine", true) && wait([] { return view("Mine").button == "Try Again"; }) && view("Mine").bad && view("Mine").text.find("nothing") != std::string::npos);
        save(file, code);
        look(mine);
        check("another file: asked again", says("has changed"));
        ask("Mine");
        check("... yes", view("Mine").asking && answer("Mine", true));
        check("... built: runs from the next start", says("when you restart Discord"));
        check("nothing runs before that", cinder_native_helper("MinePlugin", "two") == nullptr);
        check("the switch says what is there", checks().ready && !checks().running);
    } else {
        g_dev = true, g_native = turn != "off";
        init(plugins, turn == "safe", on_change);
        const native_plugins::Plugin shared{"folder", {"A", "B"}, false};
        check("one disabled plugin keeps the shared library off", !shared.all_enabled([](const auto& n) { return n == "A"; }));
        check("both enabled", shared.all_enabled([](const auto&) { return true; }));
        auto asked = mine;
        asked[0].on = turn != "unused";
        const bool linked = turn == "link" && make_link();
        start(asked);
        check("a manual relaunch waits only while the native startup note is present",
              plugin_start_notes().try_relaunch().owns_lock() == !fs::exists(note));
        const bool runs = cinder_native_helper("MinePlugin", "two") != nullptr;
        if (turn == "run" || turn == "crash") {
            check("loaded", runs);
            check("the note for a crash is there", fs::exists(note));
            look(mine);
            check("... and the page says it runs", says("code runs."));
            g_dev = false;
            check("Development mode off does not unload running code", says("still loaded until you close Discord"));
            g_dev = true; g_native = false;
            check("Native code off also needs a restart", says("still loaded until you close Discord"));
            g_native = true;
#ifndef _WIN32
            if (turn == "run") {
                fs::create_symlink("native.cpp", plugins / "Mine" / "more.cpp");
                look(mine);
                check("C++ that can't be built any more: the page says why, and what runs", says("One of its C++ files is a link. The version from before runs."));
                fs::remove(plugins / "Mine" / "more.cpp");
                if (geteuid() != 0) {   // (root may look into every folder)
                    look(mine);
                    says("code runs.");
                    fs::permissions(plugins / "Mine", fs::perms::none);
                    look(mine);
                    check("nobody may look into its folder", says("files are gone"));
                    fs::permissions(plugins / "Mine", fs::perms::owner_all);
                    look(mine);
                    check("... and they may again: its yes is still there", says("code runs."));
                }
                make_link();
                look(mine);
                check("a link instead of its folder: said, and that the old one runs until the end", says("is a link to another place.") && says("What was built before runs until Discord is closed."));
                put_back();
            }
#endif
            if (turn == "crash") { printf("%d/%d checks passed\n", all - bad, all); fflush(stdout); std::_Exit(bad); }
        } else {
            check(("not loaded: " + turn).c_str(), !runs);
            check("... and no note for a crash", !fs::exists(note));
            look(mine);
            if (linked) check("a link instead of its folder: the page says so, and nothing about an old version", says("is a link to another place.") && view("Mine").text.find("before") == std::string::npos);
            if (turn == "link") put_back();
            if (turn == "cut") check("the page says what happened, and it can be built again", says("closed within a minute") && view("Mine").button == "Build");
            if (turn == "cut") check("... and doesn't say that it is the plugin's fault", says("sometimes closes by itself") && says("to be safe") && says("select Build"));
            if (turn == "cut") { ask("Mine"); check("... with a new question", view("Mine").asking); }
        }
    }
    printf("%d/%d checks passed\n", all - bad, all);
    fflush(stdout);
    return bad ? 1 : 0;
}
