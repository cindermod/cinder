// core/user_native.cpp: a user plugin's C++, from its files to its hooks, with the compiler of this computer. argv[1]: the
// runtime folder, argv[2]: a new, empty folder of the test's own; what it makes stays there.
#include <cstdio>
#include <cstdarg>
#include <atomic>
#include <cstring>
#include <fstream>
#include <set>
#include <sstream>
#include <thread>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <csignal>
#include <sys/wait.h>
#include <unistd.h>
#endif
#include "core/dev_files.h"
#include "core/features.h"
#include "core/plugins.h"
#include "core/run_tool.h"
#include "core/user_native.h"
using namespace user_native;

static std::string g_log;
void vp_log(const char* fmt, ...) { char s[1024]; va_list a; va_start(a, fmt); vsnprintf(s, sizeof s, fmt, a); va_end(a); g_log += s; g_log += '\n'; }
#ifndef _WIN32
void cinder_exception_stopped(const void*) noexcept {}
#endif
static int all = 0, bad = 0;
static void check(const char* what, bool ok, const std::string& more = "") {
    all++;
    if (!ok) bad++, printf("FAIL %s\n     %s\n", what, more.c_str());
}
static bool save(const fs::path& p, const std::string& s) {
    std::error_code ec;
    fs::create_directories(p.parent_path(), ec);
    std::ofstream f(p, std::ios::binary | std::ios::trunc);
    f << s;
    f.close();
    return !f.fail();
}
static size_t count_in(const fs::path& p) {
    std::error_code ec;
    size_t n = 0;
    for (fs::directory_iterator it(p, ec), end; !ec && it != end; it.increment(ec)) n++;
    return n;
}

// A Cinder that only writes down what it is asked.
static std::string g_asked;
static CinderSmolStr g_filter = nullptr;
static CinderNativeApi fake() {
    CinderNativeApi a{};
    a.size = sizeof a, a.version = CINDER_NATIVE_API;
    a.log = [](const char* s) { vp_log("%s", s); };
    a.symbol = [](const char* name, int kind) { g_asked += std::string(name) + std::to_string(kind) + " "; return kind ? nullptr : (uint8_t*)&g_asked; };
    a.hook = [](const char* name, void*, void**) { g_asked += std::string("hook:") + name + " "; cinder_features::hooked(&g_asked); return 1; };
    a.plugin_enabled = [](const char* p, int) { return (int)!strcmp(p, "Mine"); };
    a.setting = [](const char*, const char* key, int, CinderPut put, void* to) { const std::string s = key ? "\"caf\xC3\xA9\"" : "{\"a\": [1, 2]}"; put(to, s.data(), s.size()); };
    a.setting_set = [](const char* p, const char* k, const char* json) { g_asked += std::string(p) + "." + k + "=" + json + " "; return 1; };
    a.feature = [](int what, int value) { what == 0 ? cinder_feature_says(value != 0) : cinder_feature_none(); };
    a.smolstr_filter = [](CinderSmolStr f) { g_filter = f; return 1; };
    a.build = [](int) { return "phoenix-1"; };
    return a;
}

// The C++ of Cinder's own plugins builds as a user's plugin too: "the same file works in both places". GitHub builds all of it.
struct Coverage { size_t built = 0, selected = 0, available = 0; };
static Coverage built_in(const fs::path& runtime, const fs::path& dir, const std::vector<Header>& headers, bool every) {
    Coverage result;
    // These use more of Cinder than plugins are offered. One that is gone from here can't come back unnoticed.
    const std::set<std::string> more = {"callTimer", "characterCounter", "customIdle", "favoriteEmojiFirst", "messageLogger", "noSystemBadge", "pictureInPicture", "showAllMessageButtons", "typingTweaks"
#ifndef _WIN32
        // These use Windows' own headers. Cinder's build has small ones of its own for them on Linux (platform/linux/include), plugins don't get those.
        , "alwaysTrust", "betterGifPicker", "betterUploadButton", "disableCallIdle", "noUnblockToJump", "replyTimestamp", "secretRingTone", "vcNarrator", "volumeBooster"
#endif
    };
    std::vector<std::string> names;
    for (const auto& e : fs::directory_iterator(runtime / "plugins")) {
        const std::string name = e.path().filename().string();
        if (!fs::exists(e.path() / "native.cpp")) continue;
        result.available++;
        if (!more.count(name) && (every || name == "noPendingCount")) names.push_back(name);
    }
    check("Cinder's own plugins with C++ were found", names.size() >= (every ? 15u : 1u), std::to_string(names.size()));
    std::vector<std::string> errors(names.size());
    std::atomic<size_t> next{0};
    std::vector<std::thread> threads;
    for (int t = 0; t < 4 && t < (int)names.size(); t++) threads.emplace_back([&, t] {
        const fs::path builds = dir / ("built-in-" + std::to_string(t));
        const Tools tools = find_tools(builds, headers);
        for (size_t i; (i = next++) < names.size();) {
            const Built b = build(builds, headers, tools, names[i], sources_in(runtime / "plugins" / names[i]));
            if (!b.ok) errors[i] = b.errors.empty() ? "no reason" : b.errors;
        }
    });
    for (auto& t : threads) t.join();
    result.selected = names.size();
    for (size_t i = 0; i < names.size(); i++) {
        if (errors[i].empty()) result.built++;
        check((names[i] + " builds in the plugins folder too").c_str(), errors[i].empty(), errors[i]);
    }
    return result;
}

int main(int argc, char** argv) {
    if (argc != 3) return 2;
    const fs::path runtime = argv[1], dir = argv[2], plugins = dir / "userplugins", builds = dir / "plugin-builds";
    std::vector<Header> headers;
    std::ifstream list(runtime / "native/headers.txt");
    for (std::string line; std::getline(list, line);) {
        std::istringstream words(line);
        std::string path, from, text;
        if (line.empty() || line[0] == '#' || !(words >> path >> from)) continue;
#ifdef _WIN32
        if (path == "linux/windows.h") continue;
#endif
        check(("there: " + from).c_str(), dev_files::read(runtime / from, text));
        headers.push_back({path, text});
    }

    // the files
    check("no C++: nothing", !sources_in(plugins / "None").any());
    save(plugins / "Js" / "index.ts", "x"); save(plugins / "Js" / "only.h", "x"); save(plugins / "Js" / "done.dll", "x");
    check("a header alone, or a finished library, is no C++", !sources_in(plugins / "Js").any());
    const std::string code = R"(#include "core/plugins.h"
#include "core/features.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "plugins/My Plugin/parts/same.h"
#include "parts/same.h"
#include <atomic>
#include <stdexcept>
static int fault(volatile int* p) { SEH_TRY { return *p; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -7; } }
static void install() {
    vp_log("made %d on %s", kPart, cinder_build());
    cinder_symbol_opt("not_there");
    cinder_hook("ui_div", nullptr, nullptr);
    cinder_smolstr_filter([](const char* s, size_t n, std::string& out) { out = std::string(s, n) + "!"; return n == 2; });
}
static NativePatch patch{"Mine", install, true, "text.typing"};
static NativePatch second{"Mine", [] { throw 5; }, true};
static NativeHelper sum{"Mine", "sum", [](const nlohmann::json& a) { return nlohmann::json(a.at(0).get<int>() + a.at(1).get<int>() + other()); }, true};
static NativeHelper settings{"Mine", "settings", [](const nlohmann::json&) {
    cinder_setting_set_number("Mine", "n", 4);
    return nlohmann::json{cinder_plugin_enabled("Mine", false), cinder_plugin_enabled("Yours", true), cinder_setting("Mine", "s"), cinder_plugin_settings("Mine")};
}, true};
#ifndef __linux__
static NativeHelper guarded{"Mine", "fault", [](const nlohmann::json&) { return nlohmann::json(fault(nullptr)); }, true};
#endif
)";
    const fs::path mine = plugins / "My Plugin";
    save(mine / "native.cpp", code); save(mine / "parts" / "same.h", "#pragma once\nconstexpr int kPart = 12;\nint other();\n");
    save(mine / "parts" / "native.cpp", "#include \"same.h\"\nint other() { return 100; }\n");
    save(mine / ".git" / "x.cpp", "no"); save(mine / "index.ts", "x");
    const Sources s = sources_in(mine);
    check("the files of the folder and those under it", s.problem.empty() && s.files.size() == 3 && s.files[0].first == "native.cpp" && s.files[2].first == "parts/same.h", s.problem);
    save(mine / "index.ts", "y");
    check("the hash is of the C++ only", sources_in(mine).hash == s.hash);
    save(mine / "parts" / "same.h", "#pragma once\nconstexpr int kPart = 13;\nint other();\n");
    const Sources newer = sources_in(mine);
    check("... and of all of it, also what else the library is made of", newer.hash != s.hash && input(newer, headers) != input(s, headers));

    std::error_code no_link;
    fs::create_directory_symlink("My Plugin", plugins / "Linked", no_link);   // (not everybody may make one on Windows)
    if (!no_link) {
        const Sources linked = sources_in(plugins / "Linked");
        check("a folder that is a link: said, and never built", linked.any() && linked.files.empty() && linked.hash.empty() && linked.problem.find("is a link") != std::string::npos, linked.problem);
        fs::create_directory_symlink("Js", plugins / "Linked Js", no_link);
        check("... and nothing about one without C++", !sources_in(plugins / "Linked Js").any());
    }

    // what the compiler says
    const std::string said = short_errors(
        "u0.cpp\r\nplugins\\X\\native.cpp(12): error C2065: 'x': undeclared identifier\r\nplugins\\X\\native.cpp(13): warning C4244: possible error\r\nplugins/X/a.cpp:3:5: error: 'y' was not declared\n"
        "native.obj : error LNK2019: unresolved external symbol \"bool __cdecl cinder_js_favorite_emojis(int)\" (?cinder_js@@YA) referenced in function \"void __cdecl f(void)\"\r\n"
        "/usr/bin/ld: /tmp/a.o: undefined reference to `gateway_inject(std::string)'\nplugin.dll : fatal error LNK1120: 1 unresolved externals\r\n", "X");
    check("errors: with the file and the line, and in words", said == "native.cpp(12): error C2065: 'x': undeclared identifier\na.cpp:3:5: error: 'y' was not declared\n"
        "Cinder doesn't offer cinder_js_favorite_emojis to plugins.\nCinder doesn't offer gateway_inject to plugins.", said);

    // what is remembered
    {
        State st(builds, save);
        check("nothing yet", st.of("My Plugin").allowed.empty() && st.crashed().empty());
        const std::string sha(64, 'a');
        Entry e;
        e.allowed = s.hash, e.built = "i", e.sha = sha;
        e.file = std::string(16, 'b') +
#ifdef _WIN32
            ".dll";
#else
            ".so";
#endif
        check("kept", st.set("My Plugin", e) && State(builds, save).of("My Plugin").file == e.file);
        save(builds / e.file, "x"); save(builds / (std::string(16, 'c') + e.file.substr(16)), "x"); save(builds / "other.dll", "x"); save(builds / "work-0123456789abcdef" / "a" / "b", "x"); save(builds / "work-mine" / "b", "x");
        st.tidy();
        check("tidied: only what is Cinder's and unused", count_in(builds) == 4 && fs::exists(builds / e.file) && fs::exists(builds / "work-mine" / "b"));
        bool tried_marker = false;
        State no_space(builds, [&](const fs::path& path, const std::string&) {
            tried_marker = path.filename() == "running.json";
            return false;
        });
        check("no startup marker on a failed atomic write", !no_space.running({"My Plugin"}) &&
              tried_marker && !fs::exists(builds / "running.json"));
        State after_failure(builds, save);
        check("a failed marker write never counts as a crash", after_failure.crashed().empty() &&
              !after_failure.of("My Plugin").cut && after_failure.of("My Plugin").file == e.file);
        check("marker saved", st.running({"My Plugin", "Gone"}));
        for (const char* bad : {"{", "[]", R"({"My Plugin":5})", R"({"My Plugin":{}})"}) {
            save(builds / "state.json", bad);
            State damaged(builds, save);
            damaged.crashed();
            damaged.tidy();
            check("damaged state leaves recovery files and builds alone", damaged.recovery_pending() &&
                  !damaged.set("New", e) && !damaged.running({}) && fs::exists(builds / "running.json") &&
                  fs::exists(builds / e.file));
        }
        check("restore the fixture", st.set("My Plugin", e));
        State blocked(builds, [](const fs::path&, const std::string&) { return false; });
        auto other = e;
        other.allowed = "changed";
        check("unsaved approval never becomes current", !blocked.set("My Plugin", other) && blocked.of("My Plugin").allowed == e.allowed);
        check("failed recovery leaves the marker for another start", blocked.crashed().size() == 1 &&
              blocked.recovery_pending() && fs::exists(builds / "running.json") && !blocked.of("My Plugin").cut);
        State next(builds, save);
        check("Discord crashed: it is cut", next.crashed() == std::vector<std::string>{"My Plugin"} && next.of("My Plugin").cut && !fs::exists(builds / "running.json"));
        int attempts = 0;
        State retry(builds, [&](const fs::path& path, const std::string& data) {
            return ++attempts > 1 && save(path, data);
        });
        check("retry a failed removal once", retry.forget("My Plugin") && attempts == 2 && retry.keys().empty());
        check("another approval", next.set("My Plugin", e));
        State locked(builds, [&](const fs::path& path, const std::string& data) {
            return path.filename() != "state.json" && save(path, data);
        });
        check("a locked approval leaves a revocation for restart", !locked.forget("My Plugin") &&
              locked.removals_pending() && fs::exists(builds / "revoked.json"));
        save(builds / "revoked.json", "[false]");
        State malformed(builds, save);
        check("a damaged revocation list blocks approval and cleanup", malformed.recovery_pending() &&
              !malformed.set("Other", e) && malformed.keys().empty());
        save(builds / "revoked.json", R"(["My Plugin"])");
        State still_locked(builds, [](const fs::path&, const std::string&) { return false; });
        check("no startup with a pending removal", still_locked.recovery_pending() && !still_locked.set("Other", e));
        State restored(builds, save);
        check("restart forgets a removed folder even if it returns", !restored.recovery_pending() &&
              restored.keys().empty() && !fs::exists(builds / "revoked.json") && State(builds, save).keys().empty());
        save(builds / "state.json", R"({"My Plugin": {"allowed": "x", "file": "../evil.dll", "sha": "1"}, "B": 5})");
        check("a file with another name is none", State(builds, save).of("My Plugin").file.empty() && State(builds, save).of("B").allowed.empty());
    }

    // a program
#ifdef _WIN32
    RunTool t;
    wchar_t system[MAX_PATH];
    GetSystemDirectoryW(system, MAX_PATH);
    t.program = fs::path(system) / "cmd.exe", t.args = {"/d", "/c", "echo", "%CINDER_TEST%&exit", "3"}, t.env = {{"CINDER_TEST", "caf\xC3\xA9"}};
#else
    RunTool t;
    t.program = "/bin/sh", t.args = {"-c", "echo $CINDER_TEST; exit 3"}, t.env = {{"CINDER_TEST", "x"}};
#endif
    RanTool r = run_tool(t);
    check("run_tool: what it says and how it ends", r.started && r.code == 3 && r.output.size() > 1, r.output);
#ifdef _WIN32
    t.args = {"/d", "/c", "ping", "-n", "30", "127.0.0.1"};
#else
    t.args = {"-c", "sleep 30 & sleep 30"};
#endif
    t.seconds = 1;
    r = run_tool(t);
    check("run_tool: it is ended in time", r.started && r.too_long && r.code == -1);
#ifndef _WIN32
    // Discord ends while the compiler works, also with a crash: nothing of the compiler goes on.
    const std::string started = (dir / "started").string();
    t.args = {"-c", "sleep 30 & echo $! $$ > '" + started + ".new'; mv '" + started + ".new' '" + started + "'; wait"}, t.seconds = 60;
    const pid_t discord = fork();
    if (discord == 0) { run_tool(t); _exit(0); }
    auto soon = [](auto what) { for (int i = 0; i < 500; i++, usleep(20000)) if (what()) return true; return false; };
    check("run_tool: a program that has started another", soon([&] { return fs::exists(started); }));
    pid_t other = 0, program = 0;
    std::ifstream(started) >> other >> program;
    // (a number that is still there without a program: whoever has it now hasn't asked how it ended)
    auto runs = [](pid_t p) {
        if (kill(p, 0) != 0) return false;
        std::ifstream f("/proc/" + std::to_string(p) + "/stat");
        std::string line;
        std::getline(f, line);
        const size_t end = line.rfind(')');
        return end == std::string::npos || end + 2 >= line.size() || line[end + 2] != 'Z';
    };
    check("... both run", other > 0 && program > 0 && runs(other) && runs(program));
    kill(discord, SIGKILL);
    waitpid(discord, nullptr, 0);
    check("... and end when Discord is gone", soon([&] { return !runs(other) && !runs(program); }));
    for (pid_t p : {other, program}) if (p > 0 && runs(p)) kill(p, SIGKILL);
#endif
    t.program = dir / "nothing.exe";
    check("run_tool: none there", run_tool(t).code != 0);

#ifndef _WIN32
    // What a compiler gets from Cinder: none of Discord's libraries, and a temporary folder that goes with the build's own.
    if (!kUnavailable) {
        Tools odd;
        odd.compiler = odd.sdk = odd.headers = true, odd.path = dir / "odd g++";
        save(odd.path, "#!/bin/sh\necho \"error: libraries [$LD_LIBRARY_PATH$LD_PRELOAD] temporary [$TMPDIR]\"\n: > \"$TMPDIR/left.s\"\nexit 1\n");
        fs::permissions(odd.path, fs::perms::owner_all);
        const char* was = getenv("LD_LIBRARY_PATH");
        const std::string before_it = was ? was : "";
        setenv("LD_LIBRARY_PATH", "/nowhere", 1);
        const size_t there = count_in(builds);
        const Built none = build(builds, headers, odd, "My Plugin", s);
        if (was) setenv("LD_LIBRARY_PATH", before_it.c_str(), 1); else unsetenv("LD_LIBRARY_PATH");
        check("the compiler gets none of Discord's libraries", !none.ok && none.errors.find("libraries []") != std::string::npos, none.errors);
        check("... and what it leaves in its temporary folder goes with the build", none.errors.find("/work-") != std::string::npos && count_in(builds) == there, none.errors);
    }
#endif

    // the compiler of this computer, then the whole way
    const Tools tools = find_tools(builds, headers);
    printf("compiler: %s (%s)\n", tools.compiler ? tools.name.c_str() : "none", tools.ready() ? "ready" : tools.why.c_str());
    const bool every = getenv("GITHUB_ACTIONS") || getenv("CINDER_ALL_NATIVE");
    if (every && !kUnavailable) check("the full native test needs a compiler", tools.compiler, tools.why);
    if (kUnavailable || !tools.compiler) { printf("%d/%d checks passed, nothing built\n", all - bad, all); return bad ? 1 : 0; }
    check("it can build and load a small file", tools.ready(), tools.why);
#ifndef _WIN32
    {
        const std::string path = getenv("PATH") ? getenv("PATH") : "";
        const fs::path bin = dir / "bin";
        auto program = [&](const char* name, const char* what) { save(bin / name, what); fs::permissions(bin / name, fs::perms::owner_all); };
        // An old or broken g++ is no reason to leave another compiler out.
        if (fs::path other; tools.name == "g++" && (on_path("clang++", &other) || on_path("c++", &other))) {
            program("g++", "#!/bin/sh\necho 'error: too old'\nexit 1\n");
            setenv("PATH", (bin.string() + ":" + path).c_str(), 1);
            const Tools second = find_tools(builds, headers);
            check("the first compiler doesn't work: the next one", second.ready() && second.name != "g++", second.name + second.why);
            for (const char* name : {"clang++", "c++"}) fs::create_symlink("g++", bin / name);
            const Tools none = find_tools(builds, headers);
            check("none works: why the first of them does not", none.compiler && !none.ready() && none.name == "g++" && none.why.find("too old") != std::string::npos, none.name + none.why);
        }
        program("g++", "#!/bin/sh\nexit 3\n");
        Tools silent;
        silent.compiler = silent.sdk = silent.headers = true, silent.path = bin / "g++";
        const std::string end = build(builds, headers, silent, "Silent", s).errors;
        check("one that fails without a word", end == "The compiler stopped (3) and said nothing.", end);
        fs::remove_all(bin);
        setenv("PATH", bin.c_str(), 1);
        check("no compiler, and a system that Cinder doesn't know", !find_tools(builds, headers).compiler && compiler_package().empty());
        program("dnf", "");
        check("the package to install", compiler_package() == "gcc-c++");
        program("apt-get", "");
        check("... on another system", compiler_package() == "g++");
        setenv("PATH", path.c_str(), 1);
        check("why a library isn't loaded", not_loaded(builds / "x.so", "/home/you/x.so: undefined symbol: other") == "The system says: undefined symbol: other." && not_loaded(builds / "x.so", "").empty());
    }
#endif
    const size_t before = count_in(builds);
    Built b = build(builds, headers, tools, "My Plugin", s);
    check("built, and the folder of the build is gone", b.ok && b.sha.size() == 64 && count_in(builds) == before + 1, b.errors);
    Sources wrong = s;
    wrong.files[0].second = "#include \"core/plugins.h\"\nint a = nothing;\nvoid gateway_inject(int);\n";
    const Built w = build(builds, headers, tools, "My Plugin", wrong);
    check("an error in it: said with the line, and nothing is made", !w.ok && w.errors.find("native.cpp") == 0 && w.errors.find("2") != std::string::npos && count_in(builds) == before + 1, w.errors);
    wrong.files[0].second = "#include \"core/plugins.h\"\nvoid gateway_inject(int);\nstatic NativePatch p{\"Mine\", [] { gateway_inject(1); }};\n";
    check("a function that Cinder doesn't offer", build(builds, headers, tools, "My Plugin", wrong).errors == "Cinder doesn't offer gateway_inject to plugins.", build(builds, headers, tools, "My Plugin", wrong).errors);
    if (!b.ok) { printf("%d/%d checks passed\n", all - bad, all); return 1; }

    static const CinderNativeApi api = fake();
    CinderNativeApi old = api;
    old.version++;
    check("another checksum: not loaded", load(builds / b.file, std::string(64, '0'), {"Mine"}, &api).problem == "The built file isn't the one that Cinder built.");
    check("another plugin's name: refused", load(builds / b.file, b.sha, {"Other"}, &api).problem.find("\"Mine\"") != std::string::npos);
    check("another version of Cinder: refused", load(builds / b.file, b.sha, {"Mine"}, &old).problem.find("another version") != std::string::npos);
    static int ours = 0;
    static NativePatch cinders{"Mine", [] { ours++; }, true};
    static NativeHelper cinders_helper{"Mine", "cinders", [](const nlohmann::json& a) { return a; }, true};
    const Loaded l = load(builds / b.file, b.sha, {"Mine"}, &api);
    check("loaded", l.problem.empty() && l.patches == 2 && l.helpers >= 2, l.problem);
    cinder_install_native_patches(false);
    check("its hooks go in, with this Cinder's functions", g_log.find("made 12 on phoenix-1") != std::string::npos && g_asked == "not_there1 hook:ui_div ", g_log + g_asked);
    const auto states = cinder_features::states();
    check("... and count as a feature, like Cinder's own", states.count("text.typing") && states.at("text.typing").state == "yes");
    check("one that throws does no harm", g_log.find("threw") != std::string::npos, g_log);
    check("Cinder's own native side of that name stays out", ours == 0 && cinder_native_helper("Mine", "cinders") == nullptr && cinder_native_helper_names("Mine").size() == (size_t)l.helpers);
    auto call = [](const char* name, const nlohmann::json& a) { const NativeHelper* h = cinder_native_helper("Mine", name); return h ? h->fn(a) : nlohmann::json("none"); };
    check("a helper", call("sum", {1, 2}) == 103);
    std::string why;
    try { call("sum", {"x", 2}); } catch (const std::exception& e) { why = e.what(); }
    check("... that throws: an error with its words", why.find("type") != std::string::npos, why);
    g_asked.clear();
    const std::string saved = call("settings", nlohmann::json::array()).dump();
    check("the settings", saved == "[true,false,\"caf\xC3\xA9\",{\"a\":[1,2]}]" && g_asked == "Mine.n=4 ", saved + g_asked);
#ifndef __linux__
    check("a fault inside SEH_TRY is caught", call("fault", nlohmann::json::array()) == -7);
#endif
    std::string out;
    auto put = [](void* to, const char* t, size_t n) { ((std::string*)to)->assign(t, n); };
    check("a filter of short texts", g_filter && g_filter("ab", 2, put, &out) == 1 && out == "ab!" && g_filter("abc", 3, put, &out) == 0);

    const auto coverage = built_in(runtime, dir, headers, every);
    printf("%d/%d checks passed, %zu/%zu selected native plugins built, %zu native.cpp folders in total\n",
           all - bad, all, coverage.built, coverage.selected, coverage.available);
    return bad ? 1 : 0;
}
