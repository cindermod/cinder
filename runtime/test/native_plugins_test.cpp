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
#include "core/dev_files.h"
#include "core/js_bundle.h"
#include "core/native_plugins.h"
#include "core/platform.h"
#include "core/plugins.h"
#include "core/user_native.h"
using namespace native_plugins;
namespace fs = std::filesystem;

static std::string g_log;
void vp_log(const char* fmt, ...) { char s[1024]; va_list a; va_start(a, fmt); vsnprintf(s, sizeof s, fmt, a); va_end(a); static std::mutex m; std::lock_guard<std::mutex> lk(m); g_log += s; g_log += '\n'; }
#ifndef _WIN32
void cinder_exception_stopped(const void*) noexcept {}
#endif
static std::atomic<bool> g_dev{false}, g_native{false};
bool cinder_setting_bool(const char*, const char* key, bool) { return std::string(key) == "nativeCode" ? g_native : g_dev; }
namespace plat {
bool write_file_atomic(const fs::path& p, const std::string& s, int64_t*) { std::error_code ec; fs::create_directories(p.parent_path(), ec); std::ofstream f(p, std::ios::binary); f << s; f.close(); return !f.fail(); }
void start_thread(size_t, std::function<void()> fn) { std::thread(std::move(fn)).detach(); }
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
static std::vector<std::string> g_kept;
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
static void check(const char* what, bool ok, const std::string& more = "") {
    all++;
    if (!ok) bad++, printf("FAIL %s\n     %s\n", what, more.c_str());
}
template <class F> static bool wait(F f) {   // at most two minutes: a compiler can be slow on a busy computer
    for (int i = 0; i < 2400; i++) { if (f()) return true; std::this_thread::sleep_for(std::chrono::milliseconds(50)); }
    return false;
}
static bool says(const char* text) { return wait([&] { return view("Mine").text.find(text) != std::string::npos; }); }
static void save(const fs::path& p, const std::string& s) { std::error_code ec; fs::create_directories(p.parent_path(), ec); std::ofstream(p, std::ios::binary) << s; }

int main(int argc, char** argv) {
    if (argc != 3) return 2;
    const fs::path plugins = fs::path(argv[1]) / "userplugins", file = plugins / "Mine" / "native.cpp", note = fs::path(argv[1]) / "plugin-builds" / "running.json";
    const std::string turn = argv[2];
    const std::string code = "#include \"core/plugins.h\"\nstatic NativeHelper two{\"MinePlugin\", \"two\", [](const nlohmann::json&) { return nlohmann::json(2); }, true};\n";
    const std::vector<Plugin> mine = {{"Mine", {"MinePlugin"}, true}};
    if (turn == "1") {
        save(file, code);
        init(plugins, false, [] {});
        start(mine);
        look(mine);
        check("both switches off: said, no button, nothing asked", says("needs Development mode") && view("Mine").button.empty() && question("Mine").hash.empty());
        g_dev = true;
        check("the second switch is off: said", says("turn on \"Native code (C++)\"") && question("Mine").hash.empty() && !allow("Mine", "x"));
        g_native = true;
        check("both on: it can be built", says("isn't built yet") && view("Mine").button == "Build");
        const Question q = question("Mine");
        check("the question is about its files", !q.hash.empty() && q.files.size() == 1 && q.files[0].first == "native.cpp" && q.files[0].second == code.size());
        check("a yes to other files: no", !allow("Mine", "0123") && !allow("Yours", q.hash));
        check("nothing was built before the yes", view("Mine").button == "Build" && g_log.find("is built") == std::string::npos, g_log);
        save(file, code + "int x = nothing;\n");
        look(mine);
        wait([&] { const std::string h = question("Mine").hash; return !h.empty() && h != q.hash; });
        check("changed: the yes for the files before counts no more", !allow("Mine", q.hash));
        check("yes: it is built, and the page has the error", allow("Mine", question("Mine").hash) && says("native.cpp(3)") ? view("Mine").button == "Try Again" && view("Mine").bad : says("native.cpp:3"), view("Mine").text);
        save(file, code);
        look(mine);
        check("another file: asked again", says("has changed") && allow("Mine", question("Mine").hash));
        check("... built: runs from the next start", says("when you restart Discord"), view("Mine").text + g_log);
        check("nothing runs before that", cinder_native_helper("MinePlugin", "two") == nullptr);
        check("the switch says what is there", checks().ready && !checks().running);
    } else {
        g_dev = true, g_native = turn != "off";
        init(plugins, turn == "safe", [] {});
        auto asked = mine;
        asked[0].on = turn != "unused";
        start(asked);
        const bool runs = cinder_native_helper("MinePlugin", "two") != nullptr;
        if (turn == "run" || turn == "crash") {
            check("loaded", runs, g_log);
            check("the note for a crash is there", fs::exists(note));
            look(mine);
            check("... and the page says it runs", says("code runs."), view("Mine").text);
            if (turn == "crash") { printf("%d/%d checks passed\n", all - bad, all); fflush(stdout); std::_Exit(bad); }
        } else {
            check(("not loaded: " + turn).c_str(), !runs, g_log);
            check("... and no note for a crash", !fs::exists(note));
            look(mine);
            if (turn == "cut") check("the page says what happened, and it can be built again", says("crashed within a minute") && view("Mine").button == "Build", view("Mine").text);
            if (turn == "cut") check("... with a new question", !question("Mine").hash.empty());
        }
    }
    printf("%d/%d checks passed\n", all - bad, all);
    fflush(stdout);
    return bad ? 1 : 0;
}
