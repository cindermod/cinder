// Plugin development (CINDER_PLUGIN_DEV, core/js.cpp): the user plugins folder while Discord runs, with the whole
// JavaScript core in Cinder's own QuickJS, its thread and its settings. Only Discord isn't there.
// Run after build.sh: sh test/plugin_dev_test.sh (from runtime).
#include "core/js.cpp"
#include <sys/stat.h>

static int bad = 0, all = 0;
static void check(const char* what, bool pass, const std::string& extra = "") {
    all++;
    if (pass) return;
    bad++;
    printf("FAIL %s%s%s\n", what, extra.empty() ? "" : ": ", extra.c_str());
}
static std::filesystem::path dir;
static std::string text(const char* file) { std::string s; plat::read_file(dir / file, s); return s; }
static bool has(const char* file, const std::string& what) { return text(file).find(what) != std::string::npos; }
static void save(const std::string& name, const std::string& src) {
    std::filesystem::create_directories((dir / "userplugins" / name).parent_path());
    plat::write_file_atomic(dir / "userplugins" / name, src);
}
static bool soon(const std::function<bool()>& ready) {
    for (int i = 0; i < 100; i++) { if (ready()) return true; std::this_thread::sleep_for(std::chrono::milliseconds(50)); }
    return false;
}
static void wait_ms(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
// JavaScript, from this thread. The answer as text.
static std::string js(const std::string& code) {
    JsScope scope(3000);
    JSValue v = JS_Eval(g_ctx, code.c_str(), code.size(), "test.js", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(v)) { log_exception("test"); return "!"; }
    const char* t = JS_ToCString(g_ctx, v);
    std::string out = t ? t : "";
    JS_FreeCString(g_ctx, t);
    JS_FreeValue(g_ctx, v);
    return out;
}
// As answer(), for whoever holds the lock already.
static void allow_locked(const char* key, const std::string& sha) {
    const std::string code = std::string("__native.userPluginAnswer('") + key + "', '" + sha + "', true)";
    JS_FreeValue(g_ctx, JS_Eval(g_ctx, code.c_str(), code.size(), "test.js", JS_EVAL_TYPE_GLOBAL));
}
static std::string question(const char* key) {
    return js(std::string("JSON.parse(__native.userPluginQuestions()).filter(q => q.key === '") + key + "').map(q => q.sha256)[0] ?? ''");
}
static std::string answer(const char* key, const std::string& sha, bool yes) {
    return js(std::string("String(__native.userPluginAnswer('") + key + "', '" + sha + "', " + (yes ? "true" : "false") + "))");
}
static std::string started() { return js("JSON.stringify(__cinder.plugins.filter(p => p.started && !p.required).map(p => p.name + ' ' + p.description).sort())"); }
static std::string plugin(const char* name, const char* description, const char* more = "") {
    return std::string("import definePlugin from '@utils/types';\nexport default definePlugin({ name: '") + name + "', description: '" + description + "', authors: [], " + more + " });\n";
}
static bool on_page(const char* name) {
    for (const PluginDef& p : cinder_plugins()) if (!strcmp(p.name, name)) return true;
    return false;
}

int main(int argc, char** argv) {
    const std::string mode = argc > 2 ? argv[2] : "";
    dir = argv[1];
    if (mode == "off") {   // without the variable: nothing is watched, a yes counts from the next start
        save("a.js", plugin("Alpha", "one"));
        plat::write_file_atomic(dir / "plugin-dev.log", "from a start with it\n");
        cinder_settings_init(dir / "settings.json");
        plat::write_file_atomic(dir / "user-plugins.json", "{\"format\": 1, \"plugins\": {}}");
        check("starts", cinder_js_init(dir / "userplugins"));
        cinder_js_start();
        const std::string sha = question("a.js");
        check("off: asked", !sha.empty());
        save("b/index.js", plugin("Beta", "one"));
        check("off: a yes is for the next start", answer("a.js", sha, true) == "true");
        wait_ms(2500);
        check("off: nothing runs", started() == "[]", started());
        check("off: a new file isn't looked at", question("b/index.js").empty() && !on_page("Beta"));
        check("off: no plugin-dev.log, and the last one is gone", !std::filesystem::exists(dir / "plugin-dev.log"));
        printf("%d/%d passed\n", all - bad, all);
        fflush(stdout);
        _exit(bad ? 1 : 0);
    }
    if (mode == "dir") {   // CINDER_JS_DIR: a plugin that this build of Cinder doesn't have in it
        const std::filesystem::path gen = dir / "out/gen";
        auto built = [&](const std::string& name, const std::string& src) {
            std::filesystem::create_directories(gen / "plugins" / name);
            std::filesystem::create_directories(dir / "plugins" / name);
            plat::write_file_atomic(gen / "plugins" / name / "index.js", src);
        };
        built("brandNew", plugin("BrandNew", "one"));
        built("deleted", plugin("Deleted", "one"));
        std::filesystem::remove(dir / "plugins/deleted");
        cinder_settings_init(dir / "settings.json");
        check("starts", cinder_js_init(dir / "userplugins"));
        cinder_js_start();
        check("new since the build: there after a start", on_page("BrandNew"));
        check("one whose folder is gone isn't", !on_page("Deleted"));
        built("another", plugin("Another", "one", "settings: undefined"));
        plat::write_file_atomic(gen / ".reload", "another\n");
        check("made while Discord runs: on the page without a start", soon([] { return on_page("Another"); }));
        check("... and off, as every plugin", started() == "[]", started());
        cinder_setting_set_bool("Another", "enabled", true);
        check("switched on: runs", soon([] { return started() == R"(["Another one"])"; }), started());
        built("another", plugin("Another", "two"));
        plat::write_file_atomic(gen / ".reload", "another\n\n");
        check("built again: runs again", soon([] { return started() == R"(["Another two"])"; }), started());
        save("mine.js", plugin("Mine", "one"));
        check("a user plugin needs no question here", soon([] { return on_page("Mine"); }));
        printf("%d/%d passed\n", all - bad, all);
        fflush(stdout);
        _exit(bad ? 1 : 0);
    }
    if (mode == "safe") {   // CINDER_SAFE=1 too: no code of a plugin of the user's runs, whatever changes
        save("old.js", "globalThis.oldRan = 'it ran';");
        plat::write_file_atomic(dir / "settings.json", R"({"plugins": {"Old": {"enabled": true}, "Cinder": {"asksUserPlugins": true}}})");
        plat::write_file_atomic(dir / "user-plugins.json", R"({"format": 1, "plugins": {"old.js": {"sha256": "0123", "allowed": true, "about": [{"name": "Old"}]}}})");
        cinder_settings_init(dir / "settings.json");
        check("starts", cinder_js_init(dir / "userplugins"));
        cinder_js_start();
        wait_ms(1200);
        save("old.js", "globalThis.oldRan = 'it ran again';");
        save("new.js", plugin("New", "one"));
        wait_ms(1500);
        check("safe mode: a changed file isn't run", js("typeof oldRan") == "undefined", js("String(globalThis.oldRan)"));
        check("safe mode: nothing is asked about a new one", question("new.js").empty() && !on_page("New"));
        printf("%d/%d passed\n", all - bad, all);
        fflush(stdout);
        _exit(bad ? 1 : 0);
    }
    // One that the user allowed once and that has changed since, and is on; one that was never allowed.
    save("old.js", plugin("Old", "changed since"));
    save("never.js", "globalThis.neverRan = 'it ran';");
    plat::write_file_atomic(dir / "settings.json", R"({"plugins": {"Old": {"enabled": true}, "Cinder": {"asksUserPlugins": true}}})");
    plat::write_file_atomic(dir / "user-plugins.json",
        R"({"format": 1, "plugins": {"old.js": {"sha256": "0123", "allowed": true, "about": [{"name": "Old"}]}, "never.js": {"sha256": "4567", "allowed": false, "about": []}}})");
    cinder_settings_init(dir / "settings.json");
    check("starts", cinder_js_init(dir / "userplugins"));
    check("says that it is on", js("JSON.parse(__native.userPluginQuestions())[0].problem") == "dev");
    cinder_feature("channel.click", false);   // as core/vpcore.cpp, after its hooks
    cinder_js_start();
    check("allowed once: runs although it changed", soon([] { return started() == R"(["Old changed since"])"; }), started());
    check("not allowed: asked, not run", !question("never.js").empty() && js("typeof neverRan") == "undefined");
    check("... and the record still has the files that were allowed", has("user-plugins.json", "0123"));
    struct stat st{};
    check("plugin-dev.log is the user's only", stat((dir / "plugin-dev.log").c_str(), &st) == 0 && (st.st_mode & 0777) == 0600);

    // ---- a new one, while Discord runs
    save("my/index.js", "import { word } from './lib/word.js';\n" + plugin("Mine", "one", "settings: undefined, start() { globalThis.said = word; }"));
    save("my/lib/word.js", "export const word = 'first';\n");
    std::string sha;
    check("new: asked about", soon([&] { return !(sha = question("my/index.js")).empty(); }));
    check("new: not run without a yes", js("typeof said") == "undefined");
    save("my/lib/word.js", "export const word = 'second';\n");   // (what it imports counts too)
    std::string sha2;
    check("changed while the question is open: another question", soon([&] { sha2 = question("my/index.js"); return !sha2.empty() && sha2 != sha; }));
    check("a yes to the old files allows nothing", answer("my/index.js", sha, true) == "changed" && js("typeof said") == "undefined");
    check("a yes counts now", answer("my/index.js", sha2, true) == "now");
    check("... it is on and started", soon([] { return js("String(globalThis.said)") == "second"; }), js("String(globalThis.said)"));
    check("... and on the Plugins page", on_page("Mine"));
    check("... and written down", has("user-plugins.json", sha2) && has("user-plugins.json", "\"Mine\""));

    // ---- it changes
    save("my/lib/word.js", "export const word = 'third';\n");
    check("a file that it imports: runs again", soon([] { return js("String(globalThis.said)") == "third"; }), js("String(globalThis.said)"));
    check("... without a question", question("my/index.js").empty());
    check("... and a normal start would ask", !has("user-plugins.json", userplugins::collect(ustr(dir / "userplugins"), "my/index.js",
        [](const std::string& p, std::string& out) { return read_file(upath(p), out); }).hash) && has("user-plugins.json", sha2));
    save("my/index.js", "this is not JavaScript");
    check("a mistake: what is wrong is in plugin-dev.log", soon([] { return has("plugin-dev.log", "failed user plugin") && has("plugin-dev.log", "SyntaxError: "); }), text("plugin-dev.log"));
    check("... and the plugin before it still runs", js("String(__cinder.plugins.find(p => p.name === 'Mine').started)") == "true");
    save("my/index.js", plugin("Mine", "two", "flux: { MESSAGE_CREATE() {} }, start() { throw new Error('the reason in full'); }"));
    check("start() that throws: with its text", soon([] { return has("plugin-dev.log", "the reason in full"); }));
    check("... which cindercore.log never has", !has("cindercore.log", "the reason in full"));
    save("my/index.js", plugin("Mine", "three", "flux: { MESSAGE_CREATE() {} }"));
    check("put right: runs", soon([] { return started().find("Mine three") != std::string::npos; }), started());
    { std::lock_guard<std::mutex> lk(g_flux_mu); check("... and gets its events", wanted_locked("MESSAGE_CREATE", false)); }

    // ---- names
    save("my/index.js", plugin("Renamed", "four"));
    check("another name: the new one is on, the old one gone", soon([] { return started() == R"(["Old changed since","Renamed four"])"; }), started());
    save("my/index.js", plugin("Old", "stolen"));
    check("it can't take another plugin's name", soon([] { return has("plugin-dev.log", "duplicate plugin Old"); }) && started().find("stolen") == std::string::npos, started());
    save("my/index.js", plugin("NoTrack", "stolen"));
    check("... nor one of Cinder's", soon([] { return has("plugin-dev.log", "duplicate plugin NoTrack"); }) &&
          js("__cinder.plugins.find(p => p.name === 'NoTrack').description").find("stolen") == std::string::npos);

    // ---- code after definePlugin() that throws: nothing of that version counts
    save("my/index.js", plugin("Renamed", "broken") + "throw new Error('after definePlugin');\n");
    check("a throw after definePlugin()", soon([] { return has("plugin-dev.log", "after definePlugin"); }));
    wait_ms(300);
    check("... leaves the plugin that ran running", started() == R"(["Old changed since","Renamed four"])", started());
    save("my/index.js", plugin("Again", "broken") + "throw new Error('with another name');\n");
    check("... with another name too", soon([] { return has("plugin-dev.log", "with another name"); }));
    save("my/index.js", plugin("Again", "five"));
    check("... which it can have once it is put right", soon([] { return started() == R"(["Again five","Old changed since"])"; }), started());

    // ---- one that needs what this Discord lacks, as at a start (plugins_lack)
    auto off_line = [](const char* name) { for (const PluginDef& p : cinder_plugins()) if (!strcmp(p.name, name) && p.off) return std::string(p.off); return std::string(); };
    save("my/index.js", plugin("Again", "six", "requires: ['channel.click']"));
    check("it needs a hook that didn't go in: off, and its page says why", soon([&] { return cinder_plugin_blocked("Again") && !off_line("Again").empty(); }) && started() == R"(["Old changed since"])", started());
    save("my/index.js", plugin("Again", "five"));
    check("... and on again without that", soon([] { return started() == R"(["Again five","Old changed since"])"; }) && off_line("Again").empty() && !cinder_plugin_blocked("Again"), started());

    // ---- taken away, and back
    std::filesystem::remove_all(dir / "userplugins/my");
    check("deleted: it stops", soon([] { return started() == R"(["Old changed since"])"; }), started());
    wait_ms(700);
    check("... and native asks for nothing of it", [] { std::lock_guard<std::mutex> lk(g_flux_mu); for (const JsPlugin& p : g_js_plugins) if (p.name == "Again") return !p.loaded; return false; }());
    save("my/index.js", plugin("Again", "five"));
    check("... and runs again when it is back", soon([] { return started() == R"(["Again five","Old changed since"])"; }), started());

    // ---- one that doesn't load at first
    save("late.js", "import { nothing } from '@utils/types';\n" + plugin("Late", "one"));
    soon([&] { return !(sha = question("late.js")).empty(); });
    check("a yes to one that can't load", answer("late.js", sha, true) == "now");
    check("... says what is missing", soon([] { return has("plugin-dev.log", "nothing"); }), text("plugin-dev.log"));
    save("late.js", plugin("Late", "two"));
    check("... and it runs once it is put right", soon([] { return started().find("Late two") != std::string::npos; }), started());
    check("a refused one stays off when it changes", js("typeof neverRan") == "undefined");
    save("never.js", "globalThis.neverRan = 'it ran now';");
    check("... and is asked about again", soon([&] { std::string now = question("never.js"); return !now.empty(); }) && js("typeof neverRan") == "undefined");

    // ---- a yes, and the files change before its turn comes
    save("race.js", plugin("Race", "one"));
    soon([&] { return !(sha = question("race.js")).empty(); });
    save("race.js", plugin("Race", "two"));
    userplugins::Plugin raced = userplugins::collect(ustr(dir / "userplugins"), "race.js", [](const std::string& p, std::string& out) { return read_file(upath(p), out); });
    {   // both in one turn of the JS lock, so the order is always this one
        JsScope scope(3000);
        allow_locked("race.js", sha);
        for (userplugins::Loader::Item& u : g_user_plugins.items) if (u.files.key == "race.js" && u.files.hash == sha) user_plugin_changed(u, std::move(raced));
    }
    check("allowed and changed at once: runs", soon([] { return started().find("Race two") != std::string::npos; }), started());
    wait_ms(500);
    save("race.js", plugin("Race", "three"));
    check("... and can still change", soon([] { return started().find("Race three") != std::string::npos; }), started());

    printf("%d/%d passed\n", all - bad, all);
    if (bad) printf("---- plugin-dev.log\n%s", text("plugin-dev.log").c_str());
    fflush(stdout);
    _exit(bad ? 1 : 0);   // (its threads have no end)
}
