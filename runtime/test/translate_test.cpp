// The user's own plugins as TypeScript and JSX: core/translate.h with Cinder's translator, and every plugin in plugins/ copied
// unchanged into a userplugins folder. There it has to define the same as the one the build made: the same description
// (__cinder.describe()), and the same fields, commands, menus and settings. In Cinder's real JS engine, with its limits.
// The report about what a plugin needs comes out of the same engine (core/plugin_report.h): what it says of plugins made for this
// test, of Cinder's own, and how long it takes. test/plugin_report_test.mjs has the rest of its rules.
// Build and run: test\translate_test.cmd (after build.cmd), test/translate_test.sh (after build.sh). It opens nothing.
#include "core/plugin_report.h"
#include "core/stand_ins.h"
#include "core/translate.h"
#include "core/user_modules.h"
#include "core/user_plugins.h"
#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <thread>
#ifdef _WIN32
#include <windows.h>
#else
#include <pthread.h>
#endif

namespace fs = std::filesystem;
void vp_log(const char*, ...) {}
static int bad = 0, all = 0;
static void check(const std::string& what, bool pass, const std::string& got = "") {
    all++;
    if (!pass) { bad++; printf("FAIL %s%s%s\n", what.c_str(), got.empty() ? "" : ": ", got.substr(0, 600).c_str()); }
}
static std::string root;
static bool read_file(const std::string& p, std::string& out) {
    std::error_code ec;
    if (!fs::is_regular_file(p, ec)) return false;
    std::ifstream f(p, std::ios::binary);
    std::stringstream s;
    s << f.rdbuf();
    out = s.str();
    return true;
}
// plat::start_thread (core/platform_win.cpp, platform/linux/platform_linux.cpp)
static void start_thread(size_t stack, std::function<void()> fn) {
    auto* job = new std::function<void()>(std::move(fn));
#ifdef _WIN32
    HANDLE t = CreateThread(nullptr, stack, [](LPVOID p) -> DWORD { auto* f = (std::function<void()>*)p; (*f)(); delete f; return 0; }, job, 0, nullptr);
    if (t) CloseHandle(t);
#else
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setstacksize(&a, stack);
    pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    pthread_t t;
    pthread_create(&t, &a, [](void* p) -> void* { auto* f = (std::function<void()>*)p; (*f)(); delete f; return nullptr; }, job);
    pthread_attr_destroy(&a);
#endif
}

// ---- Cinder's engine, as core/js.cpp sets it up, without Discord
static UserModules modules;
static std::map<std::string, std::string> user_files, stand_in_files;
static stand_ins::StandIns parts;
// The module for what a user's file imports from `n` when something of it is missing, else "".
static std::string stand_in(const std::string& b, const std::string& n, bool there) {
    if (b.rfind("user:", 0) != 0) return "";
    const std::string file = b.substr(5), mine = modules.name(file), src = parts.module(file, n, there, mine.substr(0, mine.find(", file ")));
    if (src.empty()) return "";
    stand_in_files[file + "\x02" + n] = src;
    return modules.name(file + "\x02" + n);
}
static std::string cinders(const std::string& n) { return "js/" + n + (n.size() > 3 && n.compare(n.size() - 3, 3, ".js") == 0 ? "" : ".js"); }
static bool is_cinders(const std::string& n) { std::string text; return n == "cinder/version" || read_file(root + cinders(n), text); }
static char* normalize(JSContext* ctx, const char* base, const char* name, void*) {
    std::string n = name, b = base ? base : "", out;
    if (const std::string* p = modules.path(b)) b = "user:" + *p;
    if (n.rfind("@", 0) == 0 || n.rfind("cinder", 0) == 0) {
        out = is_cinders(n) ? stand_in(b, n, true) : n;
        if (out.empty()) out = cinders(n);
    }
    else if (userplugins::relative(n)) {
        std::string p = b.substr(0, b.find_last_of('/') + 1) + n;
        if (p.rfind("user:", 0) == 0) {
            p = userplugins::neighbour(b.substr(5, b.find_last_of('/') - 4), n);
            const std::string f = userplugins::resolve(p, [](const std::string& x) { return user_files.count(x) > 0; });
            out = f.empty() && userplugins::style_sheet(n) ? "js/cinder/styleSheet.js" : modules.name(f.empty() ? p : f);
        } else out = userplugins::collapse(userplugins::ending_of(p) == ".js" ? p : p + ".js");
    } else out = n;
    if (std::string text; b.rfind("user:", 0) == 0 && out == n && n == "electron" && userplugins::library(modules.own_folder(b.substr(5)), n, [](const std::string& x) { return user_files.count(x) > 0; }).empty()) out = "js/cinder/electron.js";
    else if (b.rfind("user:", 0) == 0 && out == n) {
        const std::string own = modules.own_folder(b.substr(5)), f = userplugins::library(own, n, [](const std::string& x) { return user_files.count(x) > 0; });
        if (std::string part = f.empty() && !userplugins::style_sheet(n) ? stand_in(b, n, false) : ""; !part.empty()) {
            out = part;
            char* r = (char*)js_malloc(ctx, out.size() + 1);
            memcpy(r, out.c_str(), out.size() + 1);
            return r;
        }
        if (f.empty() && !userplugins::style_sheet(n)) { JS_ThrowReferenceError(ctx, "%s", userplugins::library_missing(own, n).c_str()); return nullptr; }
        out = f.empty() ? "js/cinder/styleSheet.js" : modules.name(f);
    }
    char* r = (char*)js_malloc(ctx, out.size() + 1);
    memcpy(r, out.c_str(), out.size() + 1);
    return r;
}
static JSModuleDef* loader(JSContext* ctx, const char* name, void*) {
    std::string src;
    const std::string* p = modules.path(name);
    if (p && stand_in_files.count(*p)) src = stand_in_files[*p];
    else if (p && user_files.count(*p)) src = user_files[*p];
    else if (!strcmp(name, "js/cinder/version.js")) src = "export const version = \"0.0.0\"; export const gitHash = \"test\";";
    else if (p || !read_file(root + name, src)) { JS_ThrowReferenceError(ctx, "no module '%s'", name); return nullptr; }
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(v)) return nullptr;
    JSModuleDef* m = (JSModuleDef*)JS_VALUE_GET_PTR(v);
    JS_FreeValue(ctx, v);
    return m;
}
struct Engine {
    JSRuntime* rt = JS_NewRuntime();
    JSContext* ctx = nullptr;
    Engine() {
        JS_SetMaxStackSize(rt, 256 * 1024);
        JS_SetModuleLoaderFunc(rt, normalize, loader, nullptr);
        ctx = JS_NewContext(rt);
        eval("globalThis.__native = new Proxy({ now: () => 1, pluginSettings: () => '{}', settingGet: () => undefined, pluginEnabled: () => false, dataLoad: () => '{}', nativeHelpers: () => '[]' },"
             " { get: (t, k) => k in t ? t[k] : () => undefined });");
        std::string core;
        read_file(root + "js/cinder.js", core);
        check("cinder.js runs", eval(core).rfind("!", 0) != 0);
        check("the boot modules run", module("js/boot.js", "import 'cinder/collate'; import 'cinder/url'; import 'cinder/stores'; import 'cinder/ui'; import '@api/MessageEvents'; import '@api/MessageAccessories'; import '@api/ChatButtons'; import 'cinder/userplugins';").empty());
        // What a plugin gave definePlugin, as text. Functions only as "fn": the build turns async ones into others.
        eval(R"JS((() => {
            const shape = (v, d) => typeof v === "function" ? "fn" : typeof v === "bigint" ? v + "n" : v === null || typeof v !== "object" ? String(v) + ":" + typeof v :
                d > 6 ? "..." : v instanceof RegExp ? String(v) : Array.isArray(v) ? "[" + v.map(x => shape(x, d + 1)).join() + "]" :
                v instanceof Map || v instanceof Set ? v.constructor.name + v.size : "{" + Object.keys(v).sort().map(k => { try { return k + "=" + shape(v[k], d + 1); } catch (e) { return k + "!" + e.name; } }).join() + "}";
            globalThis.__shape = p => shape(p, 0);
        })();)JS");
    }
    ~Engine() {}   // (never freed: qjs_smoke.cpp says why)
    std::string error() {
        JSValue e = JS_GetException(ctx), st = JS_GetPropertyStr(ctx, e, "stack");
        std::string out = "!";
        for (JSValue v : {e, st}) if (const char* s = JS_ToCString(ctx, v)) { out += std::string(s) + "\n"; JS_FreeCString(ctx, s); }
        JS_FreeValue(ctx, st);
        JS_FreeValue(ctx, e);
        return out;
    }
    std::string eval(const std::string& code) {
        JSValue v = JS_Eval(ctx, code.c_str(), code.size(), "test.js", JS_EVAL_TYPE_GLOBAL);
        std::string out;
        if (JS_IsException(v)) return error();
        if (const char* s = JS_ToCString(ctx, v)) { out = s; JS_FreeCString(ctx, s); }
        JS_FreeValue(ctx, v);
        return out;
    }
    std::string module(const std::string& name, const std::string& src) {
        JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name.c_str(), JS_EVAL_TYPE_MODULE);
        if (JS_IsException(v)) return error();
        JSContext* c;
        for (int i = 0; i < 10000 && JS_ExecutePendingJob(rt, &c) > 0; i++) {}
        std::string out;
        if (JS_PromiseState(ctx, v) == JS_PROMISE_REJECTED) { JS_Throw(ctx, JS_PromiseResult(ctx, v)); out = error(); }
        JS_FreeValue(ctx, v);
        return out;
    }
};

// As core/js.cpp learn_modules(): what these files import, and what Cinder's modules have.
static void learn(Engine& e, const std::map<std::string, std::string>& files) {
    for (const auto& f : files) parts.read(f.first, user_files[f.first]);
    const auto unknown = parts.unknown(files, is_cinders);
    if (unknown.empty()) return;
    const std::string err = e.module("js/names.js", stand_ins::StandIns::question(unknown));
    check("the names of Cinder's modules", err.empty(), err);
    parts.known(nlohmann::json::parse(e.eval("__cinder.moduleNames()"), nullptr, false));
}

int main(int argc, char** argv) {
    root = argc > 1 ? argv[1] : ".";
    if (root.back() != '/') root += "/";
    std::string script, reader;
    if (!read_file(root + "out/gen/translator.js", script) || !read_file(root + "out/gen/plugin_report.js", reader)) { puts("no out/gen/translator.js or plugin_report.js: run the build first"); return 2; }
    printf("translator: %zu bytes, reader: %zu bytes\n", script.size(), reader.size());
    const std::string with_reader = script + reader;   // as core/js.cpp does it
    using Clock = std::chrono::steady_clock;
    auto ms = [](Clock::time_point a) { return std::chrono::duration<double, std::milli>(Clock::now() - a).count(); };

    // The timer only covers files sent to the translator. Plain JS runs unchanged.
    auto source_lines = [](const std::string& text) -> size_t {
        return std::count(text.begin(), text.end(), '\n') + (!text.empty() && text.back() != '\n');
    };
    check("also count a last line without a newline", source_lines("") == 0 && source_lines("one\n") == 1 && source_lines("one\ntwo") == 2);

    // ---- one file
    double first_ms = 0;
    {
        translate::Translator t(script, start_thread);
        auto t0 = Clock::now();
        translate::Result r = t.file("const a: number = 1;\ninterface X {\n  y: string\n}\nexport default <div a={a as any}>{...[1]}</div>;\n", "/u/a.tsx");
        first_ms = ms(t0);
        printf("the first file, engine included: %.0f ms\n", first_ms);
        check("types go, JSX becomes __cinder.h", r.ok && r.code.find("number") == std::string::npos && r.code.find("__cinder.h('div'") != std::string::npos, r.error + r.code);
        check("every line stays where it was", std::count(r.code.begin(), r.code.end(), '\n') == 5 && r.code.rfind("\nexport default") == r.code.find("export default") - 1, r.code);
        r = t.file("const f = <T>(x: T) => x;\nconst n = <number>f(1);\nexport default n;", "/u/a.ts");
        check("in a .ts file <T> is a type and no element", r.ok && r.code.find("__cinder") == std::string::npos, r.error + r.code);
        r = t.file("export default <>{1}</>;", "/u/a.jsx");
        check("a fragment in a .jsx file", r.ok && r.code.find("__cinder.Fragment") != std::string::npos, r.error + r.code);
        r = t.file("import { type A, b } from './x';\nimport type { C } from './y';\nexport const c = b as C;\nexport enum E { X = 1, Y }\nexport const enum F { Z = 'z' }", "/u/a.ts");
        check("imports of types go, enums work", r.ok && r.code.find("./y") == std::string::npos && r.code.find("'./x'") != std::string::npos && r.code.find("F") != std::string::npos, r.error + r.code);
        r = t.file("const a = 1;\n\nconst b = = 2;\n", "/u/a.ts");
        check("a mistake: what and in which line", !r.ok && r.line == 3 && !r.error.empty() && r.error.find('(') == std::string::npos, std::to_string(r.line) + " " + r.error);
        r = t.file("export default " + std::string(200000, '['), "/u/a.ts");
        check("200,000 brackets end in an error", !r.ok && !r.error.empty(), r.error);
        r = t.file("let a: number = 1;", "/u/a.ts");
        check("... and the next file works", r.ok, r.error);
        r = t.file("", "/u/a.ts");
        check("an empty file", r.ok && r.code.empty(), r.error + r.code);
        r = t.file("export default typeof __native + typeof __cinder + typeof require;", "/u/a.ts");
        check("text in, text out: nothing of the file runs", r.ok && r.code.find("typeof __native") != std::string::npos);
        translate::Translator none("throw new Error('x')", start_thread);
        check("a translator that doesn't start is an error, not a wait", !none.file("a", "/u/a.ts").ok);
    }

    // ---- what a plugin needs that Cinder doesn't have
    {
        translate::Translator t(with_reader, start_thread);
        auto said = [](const plugin_report::Report& r) {
            std::string s = r.verdict;
            for (const auto& l : r.lines) {
                s += std::string(" ") + (l.stops ? "!" : "") + l.kind;
                for (const auto& n : l.names) s += ":" + n;
            }
            return s;
        };
        auto of = [&](std::map<std::string, std::string> files, const std::string& host = "") {
            plugin_report::Plugin p;
            p.entry = files.count("/u/a/index.tsx") ? "/u/a/index.tsx" : "/u/a/index.js";
            p.own = "/u/a";
            p.files = std::move(files);
            return said(plugin_report::read(t, p, host));
        };
        const std::string head = "import definePlugin from \"@utils/types\";\n", send = head + "export default definePlugin({ name: \"A\", onBeforeMessageSend(_, m) { m.content += \"!\"; } });";
        std::string r = of({{"/u/a/index.tsx", head + "import type { X } from \"@api/Nowhere\";\nimport { b } from \"./b\";\nexport default definePlugin({ name: \"A\", patches: [{}], start(x?: X) { b(); } });"},
                            {"/u/a/b.js", "import gone from \"@api/Gone\";\nexport const b = () => gone(`document`);"}});
        check("a .tsx file and a .js file of one plugin", r == "stops !module:@api/Gone patches", r);
        r = of({{"/u/a/index.js", send}});
        check("a plugin in plain JavaScript", r == "clear", r);
        r = of({{"/u/a/index.js", send}}, R"({"platform":"linux","states":{"message.send":"no"}})");
        check("what this Cinder can't do", r == "nothing feature:message.send", r);
        const auto t0 = Clock::now();
        r = of({{"/u/a/index.tsx", send}, {"/u/a/b.ts", "const a = = 1;"}, {"/u/a/c.js", std::string(200000, '[')}, {"/u/a/d.js", "x"}});
        check("files that nothing imports can have mistakes", r == "clear", r);
        r = of({{"/u/a/index.tsx", "import \"./b\"; import \"./c\"; import \"@api/Gone\";\n" + send}, {"/u/a/b.ts", "const a = = 1;"}, {"/u/a/c.js", std::string(200000, '[')}});
        check("one with a mistake is unread, and the reason in another is still there", r == "unread module:@api/Gone", r);
        r = of({{"/u/a/index.js", std::string(200000, '[')}});
        check("only brackets", r == "unread", r);
        std::string big;
        while (big.size() < 7u << 20) big += "a.b(c, { d: [1, 2] });\n";
        r = of({{"/u/a/index.js", big}});
        printf("7 MB of code: %.0f ms\n", ms(t0));
        check("7 MB of code", r == "unread" && ms(t0) < 3 * translate::kFileMs, r);
        r = of({{"/u/a/index.js", send}});
        check("... and the next plugin is read", r == "clear", r);
        check("the translator alone has no report", said(plugin_report::read(*std::make_unique<translate::Translator>(script, start_thread), {"/u/a.js", "", "", {{"/u/a.js", "1"}}, {}}, "")) == "unread");
    }

    // ---- every plugin of Cinder's as one of the user's
    const std::string dir = "/userplugins";
    std::vector<std::string> names, entries;
    std::error_code ec;
    for (const auto& d : fs::directory_iterator(root + "plugins", ec)) {
        std::string x;
        for (const char* e : userplugins::kEndings) if (x.empty() && fs::exists(d.path() / (std::string("index") + e), ec)) x = std::string("index") + e;
        if (x.empty()) continue;   // C++ only
        names.push_back(d.path().filename().string());
        entries.push_back(dir + "/" + names.back() + "/" + x);
    }
    check("there are plugins", names.size() > 100);
    modules.plugins(entries, dir);
    // petpet's library, where its author would put it for others: a file beside index.tsx
    const std::map<std::string, std::string> added{{dir + "/petpet/gifenc.js", root + "tools/node_modules/gifenc/dist/gifenc.esm.js"}};
    auto read = [&](const std::string& p, std::string& out) {
        if (auto it = added.find(p); it != added.end()) return read_file(it->second, out);
        return p.rfind(dir + "/", 0) == 0 && read_file(root + "plugins" + p.substr(dir.size()), out);
    };

    Engine built, user;
    translate::Translator t(script, start_thread), reads(with_reader, start_thread);
    double spent = 0;
    size_t lines = 0;
    int files = 0, same = 0;
    double reading = 0, slowest = 0;
    size_t read_bytes = 0;
    std::map<std::string, std::string> verdicts;   // each verdict -> the plugins
    // definePlugin stages the new definitions. Only endUser puts them in plugins.
    // Finish each entry separately, as the real loader does, before comparing it.
    auto finish = [](Engine& e) {
        return e.eval(R"JS((() => {
            const page = JSON.parse(__cinder.endUser());
            const added = __cinder.plugins.slice(__n);
            if (!added.length || page.length !== added.length || added.some((p, i) => page[i].name !== p.name))
                throw Error("missing definition or description");
            if (added.some((p, i) => page[i].description !== String(p.description ?? "")))
                throw Error("unreadable plugin description");
            return JSON.stringify(added.map((p, i) => [p.name, __shape(p), page[i]]))
                .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "uuid");
        })())JS");
    };
    for (const std::string& entry : modules.plugins()) {
        const std::string key = entry.substr(dir.size() + 1), name = key.substr(0, key.find('/'));
        std::string src;
        if (!read_file(root + "out/gen/plugins/" + name + "/index.js", src)) { check(name + ": the build made it", false); continue; }
        const userplugins::Plugin p = userplugins::collect(dir, key, read);
        bool ok = !p.hash.empty();
        check(name + ": the copy was collected", ok);
        for (const auto& [path, text] : p.files) {
            if (translate::ending(path).empty()) { user_files[path] = text; continue; }
            files++;
            lines += source_lines(text);
            const auto t0 = Clock::now();
            translate::Result r = t.file(text, path);
            spent += ms(t0);
            check(name + ": " + path.substr(path.rfind('/') + 1) + " is translated", r.ok, std::to_string(r.line) + " " + r.error);
            ok = ok && r.ok;
            user_files[path] = r.code;
        }
        if (!ok) continue;
        {
            plugin_report::Plugin one = plugin_report::take(p);
            const auto t0 = Clock::now();
            const plugin_report::Report r = plugin_report::read(reads, one, "");
            const double took = ms(t0);
            reading += took, slowest = std::max(slowest, took);
            for (const auto& f : p.files) read_bytes += f.second.size();
            verdicts[r.verdict] += " " + name;
            check(name + ": what stops it", r.verdict != "stops" && r.verdict != "unread", r.lines.empty() ? r.verdict : r.lines[0].kind + (r.lines[0].names.empty() ? "" : " " + r.lines[0].names[0]));
        }
        learn(user, p.files);
        for (Engine* e : {&built, &user})
            e->eval("globalThis.__n = __cinder.plugins.length; __cinder.beginUser()");
        const std::string err = built.module("plugins/" + name + "/index.js", src);
        const std::string other = user.module(modules.name(entry), user_files[entry]);
        check(name + ": the built one loads", err.empty(), err);
        check(name + ": the copy loads", other.empty(), modules.readable(other));
        if (!err.empty() || !other.empty()) {
            for (Engine* e : {&built, &user}) e->eval("__cinder.endUser('')");
            continue;
        }
        const std::string a = finish(built), b = finish(user);
        const bool valid = a.starts_with("[[") && b.starts_with("[[");
        size_t at = 0;
        while (at < a.size() && at < b.size() && a[at] == b[at]) at++;
        at = at > 60 ? at - 60 : 0;
        check(name + ": the copy defines the same", valid && a == b, "built " + a.substr(at, 200) + "\n     copy  " + b.substr(at, 200));
        same += valid && a == b;
    }
    {
        // ... and without that file
        Engine e;
        const std::string petpet = dir + "/petpet/index.ts";
        user_files.erase(dir + "/petpet/gifenc.js");
        const std::string err = e.module(modules.name(petpet), user_files[petpet]);
        check("a library that isn't there: its name, and where it belongs", err.find("the library \"gifenc\"") != std::string::npos && err.find("into the plugin's folder as gifenc.js") != std::string::npos, err);
    }
    {
        // A plugin with style sheets, written for Vencord: each import gives a name and nothing else, and code called like one stays code.
        Engine e;
        const std::string main = dir + "/petpet/look/index.ts";
        user_files[dir + "/petpet/look/colours.css.ts"] = "export default 'code';";
        user_files[main] = "import './styles.css'; import '../look/a/b.css'; import c, * as all from './x.css?managed'; import d from 'theme.css'; import f from './colours.css';\n"
                           "globalThis.__look = JSON.stringify([c, c === d, Object.keys(all), f]);";
        const std::string err = e.module(modules.name(main), user_files[main]);
        check("a plugin with style sheets loads", err.empty(), err);
        const std::string look = e.eval("__look");
        check("a style sheet is a name, and code called like one is code", look == "[\"style sheet\",true,[\"default\"],\"code\"]", look);
        // The constants that Vencord's build writes into a plugin
        user_files[main] = "globalThis.__c = JSON.stringify([IS_WEB, IS_EXTENSION, IS_USERSCRIPT, IS_DISCORD_DESKTOP, IS_VESKTOP, IS_EQUIBOP, IS_DEV, IS_REPORTER, IS_ANTI_CRASH_TEST, IS_STANDALONE, IS_UPDATER_DISABLED, VERSION]);";
        const std::string other = e.module(modules.name(main) + "?2", user_files[main]);
        check("... and one that asks for the constants of Vencord's build", other.empty(), other);
        const std::string c = e.eval("__c");
        check("their values", c == "[false,false,false,false,false,false,false,false,false,true,true,\"0.0.0\"]", c);
    }
    check("compared every plugin", size_t(same) == names.size());
    check("nothing that Cinder's own plugins import is missing", stand_in_files.empty(), stand_in_files.empty() ? "" : stand_in_files.begin()->first);
    {
        // What one of the user's own imports of Vencord's and Cinder doesn't have (core/stand_ins.h, js/cinder/standin.js)
        Engine e;
        const std::string a = dir + "/askerOne/index.js", helper = dir + "/askerOne/help.js", b = dir + "/askerTwo/index.js";
        modules.later(a, 901), modules.later(b, 902);
        const std::string use = "const why = f => { try { f(); return 'nothing'; } catch (e) { return e.message; } };\n";
        auto run = [&](const std::string& entry, std::map<std::string, std::string> files) {
            for (const auto& [path, text] : files) user_files[path] = text;
            learn(e, files);
            e.eval("__cinder.beginUser('{}', '[]', '[]', " + nlohmann::json(modules.name(entry)).dump() + ")");
            const std::string err = e.module(modules.name(entry), user_files[entry]);
            e.eval("__cinder.endUser(" + std::string(err.empty() ? "'1'" : "''") + ")");
            return modules.readable(err);
        };
        auto lacks = [](const std::string& what) { return "This plugin uses " + what + ", which Cinder doesn't have."; };
        std::string err = run(a, {{a, use + "import D, { thing as renamed } from '@plugins/gone';\nimport * as W from '@webpack/common';\nimport { React, GoneStore } from '@webpack/common';\nimport { help } from './help';\nimport '@equicordplugins/other';\n"
                "const { AlsoGone } = W, top = GoneStore.Types.A;\n"
                "globalThis.__a = { why, GoneStore, W, D, f: { def: () => D(), named: () => renamed.x, star: () => W.GoneToo.x(), star2: () => AlsoGone(), top: () => `${top}`, store: () => new GoneStore(), json: () => JSON.stringify({ a: [GoneStore] }), json2: () => JSON.stringify(GoneStore),"
                " text: () => 'a' + GoneStore, key: () => ({ [GoneStore]: 1 }), list: () => [...GoneStore], take: () => { const [x] = GoneStore; }, spread: () => ({ ...GoneStore }), rest: () => { const { ...x } = GoneStore; }, copy: () => Object.assign({}, GoneStore),"
                " keys: () => Object.entries(GoneStore), from: () => Array.from(GoneStore), loop: () => { for (const k in GoneStore); }, of: () => new Map(GoneStore), inst: () => ({}) instanceof GoneStore, less: () => GoneStore < 1, same: () => GoneStore == 'x', num: () => Math.max(GoneStore), set: () => { GoneStore.x = 1; },"
                " re: () => 'abc'.replace('b', GoneStore), test: () => /a/.test(GoneStore), date: () => new Date(GoneStore), url: () => encodeURIComponent(GoneStore), sort: () => [3, 2].sort(GoneStore), bytes: () => new Uint8Array(GoneStore), big: () => BigInt(GoneStore), sym: () => Symbol(GoneStore), reflect: () => Reflect.construct(GoneStore, []), bind: () => GoneStore.call(null) },"
                " react: React === __cinder.React || !!React.createElement, help, run: async () => { await null; const m = await import('@plugins/later'); return [why(() => m.start()), why(() => m.default())].join('|'); } };\n"
                "class Mine extends GoneStore { } globalThis.__a.Mine = Mine;\nimport definePlugin from '@utils/types';\nexport default definePlugin({ name: 'AskerOne', authors: [], description: 'x' });"},
            {helper, "import { GoneStore, GoneInHelper } from '@webpack/common';\nexport const help = () => [GoneStore, () => GoneInHelper()];"}});
        check("a plugin that imports what Cinder doesn't have loads", err.empty(), err);
        const std::string store = lacks("Vencord's GoneStore");
        const std::pair<const char*, std::string> want[] = {{"def", lacks("code of another plugin (gone: gone)")}, {"named", lacks("code of another plugin (gone: thing)")}, {"star", lacks("Vencord's GoneToo")}, {"star2", lacks("Vencord's AlsoGone")}, {"top", lacks("Vencord's GoneStore.Types.A")}};
        for (const auto& [f, w] : want) { const std::string got = e.eval(std::string("__a.why(__a.f.") + f + ")"); check(std::string("a part that isn't there: ") + f, got == w, got); }
        const std::string others = e.eval("Object.keys(__a.f).slice(5).map(k => [k, __a.why(__a.f[k])]).filter(([, t]) => t !== " + nlohmann::json(store).dump() + ").map(x => x.join(': ')).join('; ')");
        check("whatever the plugin does with it, it gets no value", others.empty(), others);
        check("what the module has is Cinder's own", e.eval("__a.react + ' ' + (typeof __a.W.useState)") == "true function");
        check("the same part in another file of the plugin is the same", e.eval("(__a.help()[0] === __a.GoneStore) + ' ' + __a.why(__a.help()[1])") == "true " + lacks("Vencord's GoneInHelper"));
        check("a class made from it", e.eval("__a.why(() => new __a.Mine())") == store, e.eval("__a.why(() => new __a.Mine())"));
        check("it is no promise", e.module("js/t1.js", "globalThis.__p = (await __a.GoneStore) === __a.GoneStore && (await Promise.resolve(__a.D)) === __a.D;").empty() && e.eval("String(__p)") == "true");
        err = e.module("js/t2.js", "globalThis.__p = await __a.run();");
        check("one imported while it runs, after an await", e.eval("String(__p)") == lacks("code of another plugin (later: start)") + "|" + lacks("code of another plugin (later: later)"), err + e.eval("String(__p)"));
        err = run(b, {{b, use + "import { OnlyTwo } from '@webpack/common';\nglobalThis.__b = { why, OnlyTwo };"}});
        check("another plugin has its own", err.empty() && e.eval("__b.why(() => __b.OnlyTwo())") == lacks("Vencord's OnlyTwo"), err);
        err = run(b, {{b, "import { OnlyTwo } from '@webpack/common';\nconst all = OnlyTwo.map(x => x);"}});
        // (the version is another module: the engine keeps the one it has)
        modules.later(dir + "\x01" "1/askerTwo/index.js", 902);
        const std::string next = dir + "\x01" "1/askerTwo/index.js";
        err = run(next, {{next, use + "import { OnlyTwo, React } from '@webpack/common';\nglobalThis.__c = { why, OnlyTwo };"}});
        check("a new version of it has new ones", err.empty() && e.eval("(__c.OnlyTwo === __b.OnlyTwo) + __c.why(() => __c.OnlyTwo())") == "false" + lacks("Vencord's OnlyTwo"), err);
        modules.later(dir + "\x01" "2/askerTwo/index.js", 902);
        const std::string third = dir + "\x01" "2/askerTwo/index.js";
        err = run(third, {{third, "import { OnlyTwo } from '@webpack/common';\nconst all = OnlyTwo.map(x => x);"}});
        check("one that needs it at its top doesn't load, and says what it is", err.find(lacks("Vencord's OnlyTwo.map")) != std::string::npos, err);
        // "@plugins/askerThree/ui" in askerThree's folder is its own file (the map of its files has it, as collect() finds it)
        const std::string own = dir + "/askerThree/index.js", ui = dir + "/askerThree/ui.js";
        modules.later(own, 904);
        err = run(own, {{own, "import { go } from '@plugins/askerThree/ui';\nglobalThis.__d = go();"}, {ui, "export const go = () => 'its own';"}});
        check("its own file under Vencord's name for it", err.empty() && e.eval("__d") == "its own", err);
        for (const char* line : {"import { missing } from 'cinder/ui';", "import x from 'somelibrary';", "import { y } from './nowhere';"}) {
            modules.later(dir + "\x01" "3/askerTwo/" + std::to_string(strlen(line)) + "/index.js", 903);
            const std::string file = dir + "\x01" "3/askerTwo/" + std::to_string(strlen(line)) + "/index.js";
            check(std::string("still no stand-in: ") + line, !run(file, {{file, line}}).empty());
        }
    }
    for (const auto& [v, n] : verdicts) printf("report %s:%s\n", v.c_str(), v == "clear" ? (" " + std::to_string(std::count(n.begin(), n.end(), ' '))).c_str() : n.c_str());
    printf("reports, translation included: %.1f ms for each plugin, the slowest %.0f ms, %zu KB of code\n", reading / std::max<size_t>(names.size(), 1), slowest, read_bytes >> 10);
    // Plugins of Cinder's that are C++ here have nothing of their own to do in a copy: the few that may say so.
    check("Cinder's own plugins aren't called useless", std::count(verdicts["nothing"].begin(), verdicts["nothing"].end(), ' ') < 15, verdicts["nothing"]);
    {
        // What the reader takes for a web page's or Vencord's isn't there in Cinder's engine, and the rest of those names is.
        std::string text;
        read_file(root + "tools/plugin-report/known.json", text);
        const auto known = nlohmann::json::parse(text, nullptr, false);
        std::istringstream in(known.value("globals", "") + " " + known.value("constants", ""));
        std::string all_names, wrong;
        for (std::string n; in >> n;) all_names += n + ";\n";
        const translate::Result r = reads.needs(all_names);
        in.clear(), in.seekg(0);
        int count = 0;
        for (std::string n; in >> n; count++) {
            const bool missing = r.code.find("page:" + n + "\"") != std::string::npos || r.code.find("constant:" + n + "\"") != std::string::npos;
            // (js/cinder/page.js has these, and they do nothing: a report names them all the same)
            const bool idle = n == "document" || n == "addEventListener" || n == "removeEventListener";
            if (missing != (idle || user.eval("typeof " + n) == "undefined")) wrong += " " + n;
        }
        check("the names of a web page", r.ok && count > 100 && wrong.empty(), wrong);
    }
    check("measured the translator", files > 0 && lines > 0);
    // The runner shows only the final line on success.
    printf("%d/%d passed, %d/%zu plugins match, %d files, %zu lines, %.1f ms/1k lines, first file %.0f ms\n",
           all - bad, all, same, names.size(), files, lines, lines ? spent * 1000 / lines : 0, first_ms);
    fflush(stdout);
    std::_Exit(bad ? 1 : 0);
}
