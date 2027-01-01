// Load real modules through the embedded runtime and check what the Plugins page receives.
// Run test\user_await_test.cmd or sh test/user_await_test.sh after building the runtime.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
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
        export default definePlugin({ name: "ViewRaw", version: "0.0.1", description: "Cinder's is newer", authors: [] });
    )JS")) return 2;

    // Plugins with a native.ts: each calls its functions when it starts and keeps what came of it in a setting.
    struct Native { const char *name, *native, *want, *note; };   // want: nullptr: native.ts can't run
    const std::string half = "Its native.ts can't run, so what needs it doesn't happen: ", why = "! Its native.ts can't run: ";
    const Native natives[] = {
        {"NativeFs", "import { readFile } from 'node:fs/promises'; import * as fs from 'fs'; import { execFile } from 'child_process'; import { promisify } from 'util'; import path from 'path'; import { shell, screen } from 'electron';\n"
                     "const run = promisify(execFile); export const fine = (_: unknown, n: number) => path.posix.join('a', String(n)); export const bad = () => readFile('x'); export const worse = () => run('ls');\n"
                     "export const other = async () => fs.existsSync('x') || shell.openPath('/') || screen;",
         "a/7 ! This plugin wants to read and write any file on this computer. Cinder doesn't allow that. A plugin can keep files of its own with \"cinder/native\". ! This plugin wants to start programs. Cinder doesn't allow that.",
         "While it ran, it asked for fs/promises.readFile, child_process.execFile and fs.existsSync, which Cinder doesn't have. Nothing happened there."},
        {"NativeTop", "import { homedir } from 'os'; const HOME = homedir(); export const fine = () => HOME;", nullptr, "This plugin uses Node's os.homedir, which Cinder doesn't have."},
        {"NativeWrong", "import './deeper'; export const fine = () => 1;", nullptr, "deeper.ts, line 1: "},
        {"NativeLibrary", "import x from 'somelibrary'; export const fine = () => x;", nullptr, "it needs the library \"somelibrary\", which isn't there."},
    };
    for (const auto& n : natives) {
        const auto folder = files / n.name;
        if (!fs::create_directory(folder)) return 2;
        std::ofstream(folder / "native.ts") << n.native << "\n";
        if (!std::strcmp(n.name, "NativeWrong")) std::ofstream(folder / "deeper.ts") << "export const a = = 1;\n";
        const std::string index = std::string("import { definePluginSettings } from '@api/Settings'; import { OptionType } from '@utils/types'; import type { fine } from './native';\n"
            "const settings = definePluginSettings({ result: { type: OptionType.STRING, description: '', default: '' } });\n"
            "const Native: { fine: typeof fine } & Record<string, any> = VencordNative.pluginHelpers.") + n.name + ";\n"
            "const say = async (fn: string) => { try { return await Native[fn](7); } catch (e) { return '! ' + e.message; } };\n"
            "export default definePlugin({ name: '" + n.name + "', description: 'native', authors: [], settings,\n"
            "    async start() { const all = [await say('fine'), await say('bad'), await say('worse')]; await say('other'); settings.store.result = all.join(' '); } });";
        if (!write_module(folder / "index.ts", index.c_str())) return 2;
    }
    cinder_settings_init(dir / "settings.json");
    for (const auto& n : natives) cinder_setting_set_bool(n.name, "enabled", true);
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
    const auto older = plugin("Older.js");
    CHECK(older && older->file_name && older->off);
    CHECK(!cinder_plugin_blocked("Older.js"));   // it may run once its version is higher, without a restart
    CHECK(!plugin("Ready.js") && !plugin("First.js"));
    cinder_js_start();   // (the plugins' start())
    for (const auto& n : natives) {
        const auto it = plugin(n.name);
        CHECK(it && !it->file_name && !it->part);   // loaded, whatever its native.ts does
        std::string got;
        for (int i = 0; i < 200 && got.empty(); i++) {
            const auto value = cinder_setting(n.name, "result");
            if (value.is_string()) got = value.get<std::string>();
            if (got.empty()) std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        std::string note;   // (a job of the JS thread's writes it: a moment later)
        for (int i = 0; i < 100 && note.empty(); i++) {
            if (const auto now = plugin(n.name); now && now->note) note = now->note;
            else std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        // (without its native.ts every function of it says why, also one that it doesn't have, and the second call too)
        const bool right = n.want ? got == n.want && note == n.note : got.rfind(why, 0) == 0 && got.find(why, 1) != std::string::npos && got.find(n.note) != std::string::npos && note.rfind(half, 0) == 0 && note.find(n.note) != std::string::npos;
        if (!right) std::printf("%s: %s\n  its page: %s\n", n.name, got.c_str(), note.c_str());
        CHECK(right);
    }
    std::printf("%d/%d checks passed, user plugin await\n", checks - failed, checks);
    std::fflush(stdout);
    std::_Exit(failed ? 1 : 0);   // The runtime has background threads.
}
