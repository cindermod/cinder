#include "core/user_native.h"
#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <random>
#include <set>
#include <sstream>
#include <stdexcept>
#include <thread>
#include "core/dev_files.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/run_tool.h"
#include "core/user_plugins.h"
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <shlobj.h>
#else
#include <dlfcn.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>
#endif

namespace user_native {
namespace {

#ifdef _WIN32
constexpr const char* kLibrary = ".dll";
#else
constexpr const char* kLibrary = ".so";
#endif
constexpr size_t kFiles = 200, kBytes = 5 << 20;

std::string utf8(const fs::path& p) { const auto s = p.generic_u8string(); return std::string(s.begin(), s.end()); }
std::string lower(std::string s) { for (char& c : s) if (c >= 'A' && c <= 'Z') c += 32; return s; }
std::string ending(const std::string& name) {
    const size_t dot = name.rfind('.');
    return dot == std::string::npos ? "" : lower(name.substr(dot));
}
bool source(const std::string& name) { const std::string e = ending(name); return e == ".cpp" || e == ".cc" || e == ".cxx"; }
bool header(const std::string& name) {
    const std::string e = ending(name);
    return e == ".h" || e == ".hpp" || e == ".hh" || e == ".hxx" || e == ".inl" || e == ".ipp" || e == ".inc";
}
// Goes into an #include line as it is.
bool good_name(const std::string& name) {
    if (name.empty() || name.size() > 100 || name.back() == ' ' || name.back() == '.') return false;
    return std::none_of(name.begin(), name.end(), [](char c) { return (unsigned char)c < 32 || c == 127 || strchr("\"\\/<>:|?*%", c); });
}
bool hex(const std::string& s, size_t n) {
    return s.size() == n && std::all_of(s.begin(), s.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}
bool library_name(const std::string& s) { return s.size() == 16 + strlen(kLibrary) && hex(s.substr(0, 16), 16) && s.substr(16) == kLibrary; }
std::string some_hex() {
    std::random_device r;
    char s[17];
    snprintf(s, sizeof s, "%08x%08x", (unsigned)r(), (unsigned)r());
    return s;
}
bool put(const fs::path& p, const std::string& text) {
    std::ofstream f(p, std::ios::binary | std::ios::trunc);
    f << text;
    f.close();
    return !f.fail();
}

// The folder of one build: "work-<16 hex>" in plugin-builds. Everything goes that is in it, but never through a link.
bool work_name(const std::string& s) { return s.size() == 21 && s.compare(0, 5, "work-") == 0 && hex(s.substr(5), 16); }
void take_apart(const fs::path& folder, int depth) {
    std::error_code ec;
    if (depth > 16 || fs::symlink_status(folder, ec).type() != fs::file_type::directory) return;
    std::vector<fs::path> in;
    for (fs::directory_iterator it(folder, ec), end; !ec && it != end; it.increment(ec)) in.push_back(it->path());
    for (const fs::path& p : in) {
        if (fs::symlink_status(p, ec).type() == fs::file_type::directory) take_apart(p, depth + 1);
        else fs::remove(p, ec);
    }
    fs::remove(folder, ec);   // (an empty one only)
}
struct Work {
    fs::path dir;
    explicit Work(const fs::path& builds) {
        std::error_code ec;
        fs::create_directories(builds, ec);
        const fs::path d = builds / ("work-" + some_hex());
        if (fs::create_directory(d, ec)) dir = d;
    }
    ~Work() { if (!dir.empty() && work_name(utf8(dir.filename()))) take_apart(dir, 0); }
    Work(const Work&) = delete;
    Work& operator=(const Work&) = delete;
};

bool put_deep(const fs::path& root, const std::string& name, const std::string& text) {
    std::error_code ec;
    const fs::path p = root / dev_files::from_utf8(name);
    fs::create_directories(p.parent_path(), ec);
    return put(p, text);
}

using Environment = std::vector<std::pair<std::string, std::string>>;   // (kEnv is never destroyed, as in core/native_plugins.cpp)
#ifdef _WIN32
// The compiler answers in English and in UTF-8 where it can, and nobody's own CL variable changes what it does.
const Environment& kEnv = *new Environment{{"CL", ""}, {"_CL_", ""}, {"LINK", ""}, {"_LINK_", ""}, {"VSLANG", "1033"}, {"NoDefaultCurrentDirectoryInExePath", "1"}, {"VSCMD_SKIP_SENDTELEMETRY", "1"}};
#else
// (Discord's own libraries aren't the compiler's, and Cinder isn't for it)
const Environment& kEnv = *new Environment{{"LD_PRELOAD", ""}, {"LD_LIBRARY_PATH", ""}, {"LC_ALL", "C"}};
#endif

// Compiles units.cpp files that are there already and glue.cpp into library. n: how many u<i>.cpp there are.
RanTool compile(const fs::path& work, const Tools& tools, size_t n) {
    RunTool t;
    t.folder = work;
    t.env = kEnv;
#ifdef _WIN32
    std::string all = "/nologo /O2 /MT /LD /EHsc /std:c++20 /utf-8 /W3 /I. native\\glue.cpp";
    for (size_t i = 0; i < n; i++) all += " u" + std::to_string(i) + ".cpp";
    all += " /Feplugin.dll /link /INCREMENTAL:NO user32.lib gdi32.lib shell32.lib ole32.lib oleaut32.lib advapi32.lib winhttp.lib ws2_32.lib\r\n";
    // vcvars64.bat is only named in the environment, so nothing in its path means something to cmd.
    if (!put(work / "build.rsp", all) || !put(work / "build.cmd", "@echo off\r\nchcp 65001 >nul\r\ncall \"%CINDER_VCVARS%\" >nul 2>&1\r\ncl.exe @build.rsp\r\nexit /b %ERRORLEVEL%\r\n")) return {};
    wchar_t system[MAX_PATH]{};
    if (!GetSystemDirectoryW(system, MAX_PATH)) return {};
    t.program = fs::path(system) / L"cmd.exe";
    t.args = {"/d", "/c", ".\\build.cmd"};
    t.env.push_back({"CINDER_VCVARS", utf8(fs::path(tools.path).make_preferred())});
#else
    t.program = tools.path;
    t.env.push_back({"TMPDIR", work.string()});   // (what a compiler that was ended leaves goes with the build's folder)
    t.args = {"-shared", "-O2", "-fno-optimize-sibling-calls", "-fPIC", "-std=c++20", "-fvisibility=hidden", "-pthread", "-I.", "-Ilinux", "native/glue.cpp"};
    for (size_t i = 0; i < n; i++) t.args.push_back("u" + std::to_string(i) + ".cpp");
    for (const char* a : {"-Wl,-z,defs", "-ldl", "-o", "plugin.so"}) t.args.push_back(a);
#endif
    return run_tool(t);
}

std::string last(const std::string& s, size_t n) { return s.size() > n ? s.substr(s.size() - n) : s; }
std::string first_lines(const std::string& s, int n) {
    size_t at = 0;
    for (; n && at != std::string::npos; n--) at = s.find('\n', at ? at + 1 : 0);
    return s.substr(0, at);
}

}  // namespace

Sources sources_in(const fs::path& folder) {
    Sources s;
    std::error_code ec;
    const auto kind = fs::symlink_status(folder, ec).type();
    if (kind != fs::file_type::directory && kind != fs::file_type::symlink) return s;
    const bool link = kind == fs::file_type::symlink;   // (looked at only to say that it has C++)
    bool cpp = false;
    size_t bytes = 0, seen = 0;
    std::vector<std::pair<fs::path, std::string>> left{{folder, ""}};
    while (!left.empty() && s.problem.empty()) {
        const auto [dir, before] = left.back();
        left.pop_back();
        for (fs::directory_iterator it(dir, ec), end; !ec && it != end && s.problem.empty(); it.increment(ec)) {
            const std::string name = utf8(it->path().filename());
            const auto type = it->symlink_status(ec).type();
            if (++seen > 5000) { s.problem = "The folder has more than 5,000 files."; break; }
            if (type == fs::file_type::directory) {
                if (name[0] != '.' && name != "node_modules" && good_name(name) && std::count(before.begin(), before.end(), '/') < 8) left.push_back({it->path(), before + name + "/"});
                continue;
            }
            if (!source(name) && !header(name)) continue;
            cpp = cpp || source(name);
            std::string text;
            if (type != fs::file_type::regular) s.problem = "One of its C++ files is a link.";
            else if (!good_name(name)) s.problem = "The name of one of its C++ files has characters that can't be used.";
            else if (s.files.size() == kFiles) s.problem = "It has more than 200 C++ files.";
            else if (const auto size = it->file_size(ec); ec || size > kBytes - bytes) s.problem = "Its C++ files have more than 5 MB.";
            else if (!dev_files::read(it->path(), text)) s.problem = "One of its C++ files can't be read.";
            else bytes += text.size(), s.files.push_back({before + name, std::move(text)});
        }
        ec.clear();
    }
    if (!cpp) return {};
    if (link) return {{}, "Its folder is a link to another place. Put the folder itself into your plugins folder.", "", true};
    std::sort(s.files.begin(), s.files.end());
    std::string all;
    for (const auto& [name, text] : s.files) all += name + '\0' + std::to_string(text.size()) + '\0' + text;
    if (s.problem.empty()) s.hash = userplugins::sha256(all);
    return s;
}

std::string input(const Sources& s, const std::vector<Header>& headers) {
    static const std::string& ours = *new std::string([&] {   // (never destroyed, as in core/native_plugins.cpp)
        std::string all = std::to_string(CINDER_NATIVE_API);
        for (const Header& h : headers) all += '\0' + h.path + '\0' + h.text;
        return userplugins::sha256(all);
    }());
    return userplugins::sha256(ours + s.hash);
}

std::string short_errors(const std::string& output, const std::string& name) {
    std::vector<std::string> out;
    std::set<std::string> seen;
    std::istringstream lines(output);
    for (std::string line; std::getline(lines, line);) {
        while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
        std::string missing;   // a function that nobody has: "... symbol "bool __cdecl x(int)" (?x@@...", "undefined reference to `x(int)'"
        const bool link = line.find("LNK2019") != std::string::npos || line.find("LNK2001") != std::string::npos, undefined = line.find("undefined reference to") != std::string::npos ||
            line.find("undefined symbol") != std::string::npos;
        if (link || undefined) {
            const size_t from = line.find_first_of(link ? "\"" : "`'", line.find(link ? "LNK20" : "undefined"));
            size_t end = from == std::string::npos ? from : line.find('(', from + 1);
            if (end == std::string::npos && from != std::string::npos) end = line.find_first_of("'\" ", from + 1);
            if (end != std::string::npos) {
                size_t at = end;
                while (at > from + 1 && (isalnum((unsigned char)line[at - 1]) || strchr("_:~", line[at - 1]))) at--;
                missing = line.substr(at, end - at);
            }
            line = missing.empty() ? "A function is used that neither the plugin nor Cinder has." : "Cinder doesn't offer " + missing + " to plugins.";
        } else {
            if (line.find("LNK1120") != std::string::npos || line.find("ld returned") != std::string::npos || line.find("linker command failed") != std::string::npos) continue;
            const std::string l = lower(line);
            if (l.find("error") == std::string::npos || l.find("warning c") != std::string::npos) continue;
            for (char& c : line) if (c == '\\') c = '/';
            for (const std::string& cut : {"plugins/" + name + "/", std::string("./")})
                if (const size_t at = line.find(cut); at != std::string::npos) line.erase(0, at + cut.size());
        }
        if (line.size() > 400) line = line.substr(0, 400) + "...";
        if (!seen.insert(line).second) continue;
        out.push_back(line);
        if (out.size() == 20) { out.push_back("... and more"); break; }
    }
    std::string s;
    for (const std::string& line : out) s += (s.empty() ? "" : "\n") + line;
    return s;
}

Built build(const fs::path& dir, const std::vector<Header>& headers, const Tools& tools, const std::string& name, const Sources& s) {
    Built b;
    if (kUnavailable) { b.errors = kUnavailable; return b; }
    if (!s.problem.empty()) { b.errors = s.problem; return b; }
    if (s.hash.empty() || !good_name(name)) { b.errors = "The name of the plugin's folder has characters that can't be used."; return b; }
    Work work(dir);
    bool ok = !work.dir.empty();
    for (const Header& h : headers) ok = ok && put_deep(work.dir, h.path, h.text);
    size_t n = 0;
    for (const auto& [path, text] : s.files) {
        const std::string at = "plugins/" + name + "/" + path;
        ok = ok && put_deep(work.dir, at, text);
        // (one file each that includes it: two files of the same name in two folders are no trouble, nor is a name to the compiler's command line)
        if (source(path)) ok = ok && put(work.dir / ("u" + std::to_string(n++) + ".cpp"), "#include \"" + at + "\"\n");
    }
    if (!ok) { b.errors = "The files for the compiler couldn't be written. Check free space and permissions of Cinder's folder."; return b; }
    const RanTool r = compile(work.dir, tools, n);
    std::string library;
    if (!dev_files::read(work.dir / (std::string("plugin") + kLibrary), library) || library.empty() || r.code > 0 || r.too_long) {
        b.errors = short_errors(r.output, name);
        if (r.too_long) b.errors = "The compiler took more than 3 minutes and was stopped.";
        else if (!r.started) b.errors = "The compiler couldn't be started.";
        else if (b.errors.empty()) {
            const std::string said = last(r.output, 600);
            b.errors = "The compiler stopped (" + std::to_string(r.code) + (said.find_first_not_of(" \r\n\t") == std::string::npos ? ") and said nothing." : "). The last it said: " + said);
        }
        return b;
    }
    const std::string file = some_hex() + kLibrary;
    std::error_code ec;
    for (int i = 0; i < 10; i++) {   // (a virus scanner looks at a new file first)
        if (i) std::this_thread::sleep_for(std::chrono::milliseconds(200));
        fs::rename(work.dir / (std::string("plugin") + kLibrary), dir / file, ec);
        if (!ec) break;
    }
#ifdef _WIN32
    if (ec) { b.errors = "The finished file couldn't be saved. Your virus scanner may have blocked it."; return b; }
#else
    if (ec) { b.errors = "The finished file couldn't be saved. Check free space and permissions of Cinder's folder."; return b; }
#endif
    b.ok = true;
    b.file = file;
    b.sha = userplugins::sha256(library);
    return b;
}

#ifndef _WIN32
std::string not_loaded(const fs::path& file, const std::string& said) {
#ifdef ST_NOEXEC
    struct statvfs disk{};
    if (statvfs(file.parent_path().c_str(), &disk) == 0 && (disk.f_flag & ST_NOEXEC)) return "Cinder's folder is on a disk where no program may run (mounted with \"noexec\").";
#endif
    const size_t at = said.find(": ");   // ("<its path>: why")
    return at == std::string::npos ? "" : "The system says: " + said.substr(at + 2) + ".";
}
bool on_path(const char* program, fs::path* at) {
    const char* path = getenv("PATH");
    std::istringstream dirs(path && *path ? path : "/usr/local/bin:/usr/bin:/bin");
    for (std::string d; std::getline(dirs, d, ':');)
        if (!d.empty() && d[0] == '/' && access((d + "/" + program).c_str(), X_OK) == 0) { if (at) *at = d + "/" + program; return true; }
    return false;
}
std::string compiler_package() {
    // (the same names as in patcher/linux.py PKGS, "cxx": test_pkg_hints.py)
    constexpr const char* kPackages[][2] = {{"apt-get", "g++"}, {"pacman", "gcc"}, {"dnf", "gcc-c++"}, {"zypper", "gcc-c++"}};
    for (const auto& [manager, package] : kPackages) if (on_path(manager)) return package;
    return "";
}
#endif

// Builds the small file and loads it.
static void try_out(const fs::path& dir, const std::vector<Header>& headers, Tools& t) {
    Sources s;
    s.files = {{"native.cpp", "#include \"core/plugins.h\"\nstatic NativeHelper answer{\"CinderCompilerTest\", \"answer\", [](const nlohmann::json& a) { return nlohmann::json(a.at(0).get<int>() + 1); }, true};\n"}};
    s.hash = "test";
    const Built b = build(dir, headers, t, "CinderCompilerTest", s);
    if (!b.ok) { t.why = first_lines(b.errors, 5); return; }
    // Loaded and let go again: it has no hooks, and nothing of it is kept.
#ifdef _WIN32
    if (HMODULE m = LoadLibraryW((dir / b.file).c_str())) { t.headers = GetProcAddress(m, "cinder_plugin_load") != nullptr; FreeLibrary(m); }
    if (!t.headers) t.why = "The test file was built but couldn't be loaded. Your virus scanner may have blocked it.";
#else
    if (void* m = dlopen((dir / b.file).c_str(), RTLD_NOW | RTLD_LOCAL)) { t.headers = dlsym(m, "cinder_plugin_load") != nullptr; dlclose(m); }
    if (!t.headers) { const char* said = dlerror(); t.why = "The test file was built but couldn't be loaded. " + not_loaded(dir / b.file, said ? said : ""); }
#endif
    std::error_code ec;
    fs::remove(dir / b.file, ec);
}

Tools find_tools(const fs::path& dir, const std::vector<Header>& headers) {
    Tools t;
#ifdef _WIN32
    PWSTR x86 = nullptr;
    fs::path installer;
    if (SHGetKnownFolderPath(FOLDERID_ProgramFilesX86, 0, nullptr, &x86) == S_OK) installer = fs::path(x86) / L"Microsoft Visual Studio" / L"Installer" / L"vswhere.exe";
    CoTaskMemFree(x86);
    std::error_code ec;
    if (installer.empty() || !fs::is_regular_file(installer, ec)) return t;
    RunTool where;
    where.program = installer;
    where.args = {"-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-format", "json", "-utf8"};
    where.seconds = 30;
    const nlohmann::json found = nlohmann::json::parse(run_tool(where).output, nullptr, false);
    if (!found.is_array() || found.empty() || !found[0].is_object()) return t;
    t.name = found[0].value("displayName", std::string("Visual Studio"));
    t.path = dev_files::from_utf8(found[0].value("installationPath", std::string())) / "VC" / "Auxiliary" / "Build" / "vcvars64.bat";
    if (!fs::is_regular_file(t.path, ec)) return t;
    t.compiler = true;
    // The SDK's folder in the registry, and one that has the header everything begins with.
    wchar_t root[MAX_PATH]{};
    DWORD size = sizeof root;
    if (RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots", L"KitsRoot10", RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY, nullptr, root, &size) == ERROR_SUCCESS)
        for (fs::directory_iterator it(fs::path(root) / L"Include", ec), end; !ec && it != end; it.increment(ec))
            if (std::error_code e2; fs::is_regular_file(it->path() / L"um" / L"windows.h", e2)) t.sdk = true;
    if (!t.sdk) return t;
    if (!kUnavailable) try_out(dir, headers, t);
    return t;
#else
    // The first that works: an old one can lack what Cinder's headers need, or be without its own library.
    t.sdk = true;
    std::set<fs::path> tried;
    for (const char* name : {"g++", "clang++", "c++"}) {
        Tools one;
        one.sdk = true, one.name = name;
        std::error_code ec;
        if (!on_path(name, &one.path)) continue;
        // ("c++" is mostly one of the two. Not asked of those: with ccache in PATH both are links to it.)
        if (!tried.insert(fs::canonical(one.path, ec)).second && one.name == "c++") continue;
        one.compiler = true;
        if (!kUnavailable) try_out(dir, headers, one);
        if (!t.compiler || one.ready()) t = std::move(one);
        if (kUnavailable || t.ready()) break;
    }
    return t;
#endif
}

// ---- what is remembered ----------------------------------------------------------------------------
State::State(fs::path dir, Write write) : dir_(std::move(dir)), write_(std::move(write)) {
    all_ = nlohmann::json::object();
    auto read = [&](const char* name, nlohmann::json& out) {
        const auto path = dir_ / name;
        std::error_code ec;
        const auto kind = fs::symlink_status(path, ec).type();
        if (kind == fs::file_type::not_found) return true;
        std::string text;
        if (ec || kind != fs::file_type::regular || !dev_files::read(path, text)) return false;
        out = nlohmann::json::parse(text, nullptr, false);
        return !out.is_discarded();
    };
    nlohmann::json entries = nlohmann::json::object(), removed = nlohmann::json::array();
    if (!read("state.json", entries) || !entries.is_object() ||
        !read("revoked.json", removed) || !removed.is_array()) return;
    for (const auto& entry : entries) {
        if (!entry.is_object() || !entry.contains("allowed") || !entry["allowed"].is_string() ||
            !entry.contains("built") || !entry["built"].is_string() ||
            !entry.contains("file") || !entry["file"].is_string() ||
            !entry.contains("sha") || !entry["sha"].is_string() ||
            (entry.contains("cut") && !entry["cut"].is_boolean())) return;
        const auto file = entry["file"].get<std::string>(), sha = entry["sha"].get<std::string>();
        if (file.empty() ? !sha.empty() : (!library_name(file) || !hex(sha, 64))) return;
    }
    for (const auto& k : removed) {
        if (!k.is_string()) return;
        removed_.push_back(k.get<std::string>());
    }
    journal_ = !removed_.empty();
    all_.swap(entries);
    readable_ = true;
    recovery_pending_ = !retry_removals();
}
bool State::forget(const std::string& key) {
    if (!readable_) return false;
    if (all_.contains(key) && std::find(removed_.begin(), removed_.end(), key) == removed_.end())
        removed_.push_back(key);
    if (retry_removals() || retry_removals()) return true;
    // The main file may be locked. Preserve the revocations separately
    // so the next start must finish them before consulting approvals.
    if (write_(dir_ / "revoked.json", nlohmann::json(removed_).dump())) journal_ = true;
    return false;
}
bool State::retry_removals() {
    if (!readable_) return false;
    if (removed_.empty()) return true;
    auto next = all_;
    for (const auto& key : removed_) next.erase(key);
    if (!commit(std::move(next))) return false;
    std::error_code ec;
    if (journal_) fs::remove(dir_ / "revoked.json", ec);
    if (ec) return false;
    journal_ = false;
    removed_.clear();
    return true;
}
std::vector<std::string> State::keys() const {
    std::vector<std::string> out;
    for (const auto& [k, v] : all_.items()) out.push_back(k);
    return out;
}
Entry State::of(const std::string& key) const {
    Entry e;
    const auto it = all_.find(key);
    if (it == all_.end() || !it->is_object()) return e;
    auto text = [&](const char* k) { const auto v = it->find(k); return v != it->end() && v->is_string() ? v->get<std::string>() : std::string(); };
    e.allowed = text("allowed"), e.built = text("built"), e.file = text("file"), e.sha = text("sha");
    if (!library_name(e.file) || !hex(e.sha, 64)) e.file = e.sha = e.built = "";
    const auto cut = it->find("cut");
    e.cut = cut != it->end() && cut->is_boolean() && cut->get<bool>();
    return e;
}
bool State::set(const std::string& key, const Entry& e) {
    if (recovery_pending_ || removals_pending()) return false;
    auto next = all_;
    if (e.allowed.empty() && e.file.empty()) next.erase(key);
    else {
        nlohmann::json& j = next[key] = {{"allowed", e.allowed}, {"built", e.built}, {"file", e.file}, {"sha", e.sha}};
        if (e.cut) j["cut"] = true;
    }
    return commit(std::move(next));
}
bool State::commit(nlohmann::json next) {
    std::error_code ec;
    fs::create_directories(dir_, ec);
    if (ec || !write_(dir_ / "state.json", next.dump(2, ' ', false, nlohmann::json::error_handler_t::replace))) return false;
    all_.swap(next);
    return true;
}
std::vector<std::string> State::crashed() {
    std::vector<std::string> out;
    std::string text;
    std::error_code ec;
    if (!readable_ || recovery_pending_) return out;
    const auto marker = dir_ / "running.json";
    if (fs::symlink_status(marker, ec).type() == fs::file_type::not_found) return out;
    recovery_pending_ = true;
    if (ec || !dev_files::read(marker, text)) return out;
    const nlohmann::json was = nlohmann::json::parse(text, nullptr, false);
    if (was.is_array() && std::all_of(was.begin(), was.end(), [](const auto& k) { return k.is_string(); })) {
        for (const auto& k : was) if (all_.contains(k.get<std::string>())) out.push_back(k.get<std::string>());
    } else out = keys();
    auto next = all_;
    for (const auto& key : out) if (next[key].is_object()) next[key]["cut"] = true;
    // Keep the marker until all changes are durable. Never start another
    // session over it if either saving or clearing it failed.
    if (!out.empty() && !commit(std::move(next))) return out;
    recovery_pending_ = !running({});
    return out;
}
bool State::running(const std::vector<std::string>& keys) {
    std::error_code ec;
    if (!readable_) return false;
    if (keys.empty()) { fs::remove(dir_ / "running.json", ec); return !ec; }
    // A partial marker would look like every native plugin had crashed.
    if (recovery_pending_ || removals_pending()) return false;
    return write_(dir_ / "running.json", nlohmann::json(keys).dump(-1, ' ', false, nlohmann::json::error_handler_t::replace));
}
void State::tidy() {
    if (recovery_pending_ || removals_pending()) return;
    std::set<std::string> used;
    for (const auto& [k, v] : all_.items()) used.insert(of(k).file);
    std::vector<fs::path> old, work;
    std::error_code ec;
    if (fs::symlink_status(dir_, ec).type() != fs::file_type::directory) return;
    for (fs::directory_iterator it(dir_, ec), end; !ec && it != end; it.increment(ec)) {
        const std::string name = utf8(it->path().filename());
        if (library_name(name) && !used.count(name)) old.push_back(it->path());
        if (work_name(name)) work.push_back(it->path());
    }
    for (const fs::path& p : old) if (fs::symlink_status(p, ec).type() == fs::file_type::regular) fs::remove(p, ec);
    for (const fs::path& p : work) take_apart(p, 0);
}

// ---- loading ---------------------------------------------------------------------------------------
namespace {
struct Part { int i; std::string plugin, name; bool portable; };
struct Parts { std::vector<Part> patches, helpers; std::vector<std::string> features; };
const char* keep(const std::string& s) { return (new std::string(s))->c_str(); }   // (as long as Discord runs, like the library)
void take(void* to, const char* text, size_t size) { ((std::string*)to)->assign(text, size); }

// The very bytes that were looked at are the ones that are loaded: the file is held open in between.
void* open_library(const fs::path& file, const std::string& sha, std::string& problem) {
    std::string bytes;
#ifdef _WIN32
    HANDLE h = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) { problem = "The built file can't be opened. Your virus scanner may have blocked this file."; return nullptr; }
    BY_HANDLE_FILE_INFORMATION info{};
    LARGE_INTEGER size{};
    DWORD got = 0;
    bool ok = GetFileInformationByHandle(h, &info) && !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) && GetFileSizeEx(h, &size) && size.QuadPart < (100 << 20);
    if (ok) bytes.resize((size_t)size.QuadPart);
    ok = ok && ReadFile(h, bytes.data(), (DWORD)bytes.size(), &got, nullptr) && got == bytes.size() && userplugins::sha256(bytes) == sha;
    HMODULE m = ok ? LoadLibraryExW(file.c_str(), nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32) : nullptr;
    CloseHandle(h);
    problem = !ok ? "The built file isn't the one that Cinder built." : m ? "" : "Windows didn't load the built file. Your virus scanner may have blocked this file.";
    return m;
#else
    const int fd = open(file.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    struct stat st{};
    bool ok = fd >= 0 && fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size < (100 << 20);
    if (ok) bytes.resize((size_t)st.st_size);
    for (size_t at = 0; ok && at < bytes.size();) {
        const ssize_t n = pread(fd, bytes.data() + at, bytes.size() - at, (off_t)at);
        if (n <= 0) ok = false; else at += (size_t)n;
    }
    ok = ok && userplugins::sha256(bytes) == sha;
    void* m = ok ? dlopen(("/proc/self/fd/" + std::to_string(fd)).c_str(), RTLD_NOW | RTLD_LOCAL) : nullptr;
    const char* said = ok && !m ? dlerror() : nullptr;
    if (fd >= 0 && !m) close(fd);   // (a loaded one stays open: the next library with this number would be taken for this one)
    problem = !ok ? "The built file isn't the one that Cinder built." : m ? "" : "The system didn't load the built file. " + not_loaded(file, said ? said : "");
    return m;
#endif
}
template <class F> F function_of(void* m, const char* name) {
#ifdef _WIN32
    return (F)(void*)GetProcAddress((HMODULE)m, name);
#else
    return (F)dlsym(m, name);
#endif
}
}  // namespace

Loaded load(const fs::path& file, const std::string& sha, const std::vector<std::string>& names, const CinderNativeApi* api) {
    Loaded l;
    if (kUnavailable) { l.problem = kUnavailable; return l; }
    void* m = open_library(file, sha, l.problem);
    if (!m) return l;
    const auto start = function_of<CinderNativeLoad>(m, "cinder_plugin_load");
    const auto patch = function_of<CinderNativePatch>(m, "cinder_plugin_patch");
    const auto helper = function_of<CinderNativeHelper>(m, "cinder_plugin_helper");
    Parts parts;
    const CinderNativeParts tell{&parts,
        [](void* to, int i, const char* plugin, int portable, const char* feature) {
            ((Parts*)to)->patches.push_back({i, plugin ? plugin : "", feature ? feature : "", portable != 0});
        },
        [](void* to, int i, const char* plugin, const char* name, int portable) {
            ((Parts*)to)->helpers.push_back({i, plugin ? plugin : "", name ? name : "", portable != 0});
        }};
    if (!start || !patch || !helper || start(api, &tell) != CINDER_NATIVE_API) { l.problem = "It was built for another version of Cinder."; return l; }
    for (const auto* list : {&parts.patches, &parts.helpers})
        for (const Part& p : *list)
            if (std::find(names.begin(), names.end(), p.plugin) == names.end()) {
                l.problem = "Its C++ is for a plugin named \"" + p.plugin + "\", which isn't in this folder. The name has to be the same as in definePlugin.";
                return l;
            }
    for (const Part& p : parts.patches) {
        auto* n = new NativePatch{keep(p.plugin), [patch, i = p.i] { if (!patch(i)) vp_log("plugins: the C++ of a user plugin threw at its start"); }, p.portable, p.name.empty() ? nullptr : keep(p.name)};
        n->users = true;
    }
    for (const Part& p : parts.helpers) {
        auto* h = new NativeHelper{keep(p.plugin), keep(p.name), [helper, i = p.i](const nlohmann::json& args) {
            std::string s;
            const bool fine = helper(i, args.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace).c_str(), take, &s) != 0;
            if (!fine) throw std::runtime_error(s);
            return nlohmann::json::parse(s, nullptr, false);
        }, p.portable};
        h->users = true;
    }
    l.patches = (int)parts.patches.size(), l.helpers = (int)parts.helpers.size();
    return l;
}

}  // namespace user_native
