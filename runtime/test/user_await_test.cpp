// Load real modules through the embedded runtime and check what the Plugins page receives.
// Run test\user_await_test.cmd or sh test/user_await_test.sh after building the runtime.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include "core/js.h"
#include "core/plugins.h"
#include "core/settings.h"

namespace fs = std::filesystem;
static int checks = 0, failed = 0;
#define CHECK(c) do { checks++; if (!(c)) { failed++; std::printf("FAIL line %d: %s\n", __LINE__, #c); } } while (0)

static PluginList::Record plugin(const char* name) {
    const auto all = cinder_plugins();
    for (size_t i = 0; i < all.size(); i++) if (!std::strcmp(all[i].name, name)) return all.pin(i);
    return nullptr;
}

static bool write_module(const fs::path& path, const char* code) {
    std::ofstream out(path);
    out << "import definePlugin from \"@utils/types\";\n" << code << "\n";
    out.close();
    return !!out;
}

int main(int argc, char** argv) {
    if (argc != 2 || !*argv[1]) return 2;
    const auto parent = fs::absolute(argv[1]);
    if (!parent.has_relative_path() || !fs::is_directory(parent)) return 2;
    const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
    const auto dir = parent / ("await-" + std::to_string(stamp));
    const auto dev = dir / "empty", files = dir / "userplugins";
    if (!fs::create_directory(dir) || !fs::create_directory(dev) || !fs::create_directory(files)) return 2;
    // Use the embedded JS. A fresh, empty development directory lets the loader try these fixtures
    // without an approval dialog. Keep all settings and data inside this one run.
#ifdef _WIN32
    if (_wputenv_s(L"CINDER_DATA_DIR", dir.c_str()) || _wputenv_s(L"LOCALAPPDATA", dir.c_str()) ||
        _wputenv_s(L"CINDER_JS_DIR", dev.c_str())) return 2;
#else
    if (setenv("CINDER_DATA_DIR", dir.c_str(), 1) || setenv("XDG_DATA_HOME", dir.c_str(), 1) ||
        setenv("CINDER_JS_DIR", dev.c_str(), 1)) return 2;
#endif
    if (!write_module(files / "Ready.js", R"JS(
        const description = await Promise.resolve("ready");
        export default definePlugin({ name: "AwaitReady", description, authors: [] });
    )JS") || !write_module(files / "Waiting.js", R"JS(
        await new Promise(() => {});
        export default definePlugin({ name: "AwaitNever", description: "too late", authors: [] });
    )JS") || !write_module(files / "First.js", R"JS(
        export default definePlugin({ name: "AwaitFirst", description: "first", authors: [] });
        await new Promise(() => {});
    )JS") || !write_module(files / "Empty.js", "export const empty = true;") || !write_module(files / "Older.js", R"JS(
        export default definePlugin({ name: "ViewRaw", version: "0.0.1", description: "the user's", authors: [] });
    )JS")) return 2;

    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(files)) { std::puts("FAIL JavaScript did not start"); return 1; }
    const auto ready = plugin("AwaitReady"), first = plugin("AwaitFirst");
    CHECK(ready && !ready->file_name && ready->description && !std::strcmp(ready->description, "ready"));
    CHECK(first && !first->file_name && first->description && !std::strcmp(first->description, "first"));
    CHECK(ready && !ready->part && !ready->note);
    CHECK(first && !first->part && !first->note);
    CHECK(!plugin("AwaitNever"));
    const auto waiting = plugin("Waiting.js"), empty = plugin("Empty.js");
    CHECK(waiting && waiting->file_name && waiting->part && !std::strcmp(waiting->part, "Can't start"));
    CHECK(waiting && waiting->note && !std::strcmp(waiting->note,
        "Waiting.js can't start: a top-level await is still pending before definePlugin. Call definePlugin first and wait in start()."));
    CHECK(empty && empty->file_name && !empty->part && !empty->note);
    // One with the name of a plugin of Cinder's is used in its place, whatever its version is.
    const auto older = plugin("ViewRaw");
    CHECK(!plugin("Older.js") && older && !older->off && !older->note && older->description && !std::strcmp(older->description, "the user's"));
    CHECK(!cinder_plugin_blocked("ViewRaw"));
    CHECK(!plugin("Ready.js") && !plugin("First.js"));
    std::printf("%d/%d checks passed, user plugin await\n", checks - failed, checks);
    std::fflush(stdout);
    std::_Exit(failed ? 1 : 0);   // The runtime has background threads.
}
