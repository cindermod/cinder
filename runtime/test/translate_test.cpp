// The user's own plugins as TypeScript and JSX: core/translate.h with Cinder's translator, and every plugin in plugins/ copied
// unchanged into a userplugins folder. There it has to define the same as the one the build made: the same description
// (__cinder.describe()), and the same fields, commands, menus and settings. In Cinder's real JS engine, with its limits.
// The report about what a plugin needs comes out of the same engine (core/plugin_report.h): what it says of plugins made for this
// test, of Cinder's own, and how long it takes. test/plugin_report_test.mjs has the rest of its rules.
// Build and run: test\translate_test.cmd (after build.cmd), test/translate_test.sh (after build.sh). It opens nothing.
#include "core/plugin_report.h"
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
static std::map<std::string, std::string> user_files;
static char* normalize(JSContext* ctx, const char* base, const char* name, void*) {
    std::string out;
    if (const std::string* p = modules.path(base ? base : "")) {
        const userplugins::Import to = userplugins::find_import(modules.own_folder(*p), *p, name, [](const std::string& x) { return user_files.count(x) > 0; },
            [](const std::string& x) { std::error_code ec; return x == "js/cinder/version.js" || fs::is_regular_file(root + x, ec); });
        if (!to.problem.empty()) { JS_ThrowReferenceError(ctx, "%s", to.problem.c_str()); return nullptr; }
        out = to.file.empty() ? to.module : modules.name(to.file);
    } else out = userplugins::our_import(base ? base : "", name);
    char* r = (char*)js_malloc(ctx, out.size() + 1);
    memcpy(r, out.c_str(), out.size() + 1);
    return r;
}
static JSModuleDef* loader(JSContext* ctx, const char* name, void*) {
    std::string src;
    const std::string* p = modules.path(name);
    if (p && userplugins::user_source(user_files, *p, src)) {}
    else if (!strcmp(name, "js/cinder/version.js")) src = "export const version = \"0.0.0\"; export const gitHash = \"test\";";
    else if (p || !read_file(root + (strncmp(name, "lib/", 4) ? "" : "out/gen/") + name, src)) { JS_ThrowReferenceError(ctx, "no module '%s'", name); return nullptr; }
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
        check("one with a mistake is unread, and the reason in another is still there", r == "stops !module:@api/Gone", r);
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
        // ... and without that file: Cinder's own. Any other library has to be there.
        Engine e;
        const std::string petpet = dir + "/petpet/index.ts";
        user_files.erase(dir + "/petpet/gifenc.js");
        const std::string err = e.module(modules.name(petpet), user_files[petpet]);
        check("a library that Cinder has", err.empty(), err);
        const std::string other = e.module(modules.name(dir + "/petpet/other.ts"), "import purr from 'purr';");
        check("one that isn't there: its name, and where it belongs", other.find("the library \"purr\"") != std::string::npos && other.find("into the plugin's folder as purr.js") != std::string::npos, other);
    }
    {
        // What the libraries do in this engine, without Node, for a plugin in a folder and for one in a single file.
        Engine e;
        for (const std::string& file : {dir + "/petpet/lib/index.ts", std::string("/elsewhere/one.ts")}) {
            const std::string err = e.module(modules.name(file), R"JS(
                import * as fflate from "fflate"; import encoder, { GIFEncoder, applyPalette, quantize } from "gifenc";
                const text = "Good morning! ".repeat(500) + "\u00e9\u{1f43e}", bytes = fflate.strToU8(text), back = b => fflate.strFromU8(b) === text;
                const packed = fflate.zipSync({ "a/b.txt": bytes, "empty": new Uint8Array() }), out = fflate.unzipSync(packed);
                const only = fflate.unzipSync(packed, { filter: f => f.name === "empty" });
                const all = [packed.length < 400, back(out["a/b.txt"]), out.empty.length === 0, Object.keys(only).join()];
                for (const kind of ["deflate inflate", "gzip gunzip", "zlib unzlib", "compress decompress"]) {
                    const [pack, unpack] = kind.split(" ");
                    all.push(back(fflate[unpack + "Sync"](fflate[pack + "Sync"](bytes, { level: 9 }))));
                }
                let wrong = ""; try { fflate.inflateSync(new Uint8Array([255, 255, 255])); } catch (e) { wrong = typeof e.code; }
                globalThis.__later = [];
                fflate.zip({ x: bytes }, { level: 1 }, (e, zip) => fflate.unzip(zip, (e2, files) => __later.push(e === null && e2 === null && back(files.x))));
                fflate.unzip(new Uint8Array(30), (e, files) => __later.push(e instanceof Error && files === null));
                fflate.gzip(bytes, () => __later.push("stopped"))();
                const rgba = new Uint8Array(4 * 16); for (let i = 0; i < 16; i++) rgba.set(i % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
                const gif = GIFEncoder(), palette = quantize(rgba, 256);
                gif.writeFrame(applyPalette(rgba, palette), 4, 4, { palette }); gif.finish();
                const g = gif.bytes();
                globalThis.__libs = JSON.stringify([all, wrong, encoder === GIFEncoder, palette.length, fflate.strFromU8(g.slice(0, 6)), g[6], g[8], g[g.length - 1]]);
            )JS");
            check("the libraries load", err.empty(), err);
            e.eval("for (let i = 0; i < 5; i++) { globalThis.__clock = (globalThis.__clock ?? 1000) + 1000; __native.now = () => __clock; __cinder.tick(); }");
            const std::string libs = e.eval("__libs"), later = e.eval("JSON.stringify(__later)");
            check("what was packed comes out again, and a GIF is one", libs == R"([[true,true,true,"empty",true,true,true,true],"number",true,2,"GIF89a",4,4,59])", libs);
            check("... with a callback, a moment later", later == "[true,true]", later);
        }
        user_files[dir + "/petpet/fflate.js"] = "export const zipSync = 'its own';";
        const std::string err = e.module(modules.name(dir + "/petpet/lib/own.ts"), "import { zipSync } from 'fflate'; globalThis.__own = zipSync;");
        check("a plugin's own copy goes before Cinder's", err.empty() && e.eval("__own") == "its own", err + e.eval("__own"));
        user_files.erase(dir + "/petpet/fflate.js");
        const std::string speed = e.eval("1") == "1" ? e.module("plugins/speed/index.js", R"JS(import { inflateSync, deflateSync } from "fflate";
            const b = new Uint8Array(1 << 20); let x = 1; for (let i = 0; i < b.length; i++) { x = (x * 48271) % 2147483647; b[i] = x % 97 < 60 ? 32 + i % 64 : x & 255; }
            globalThis.__b = b; globalThis.__d = deflateSync(b); globalThis.__i = () => inflateSync(__d).length;)JS") : "";
        const auto t0 = Clock::now();
        check("... and Cinder's own plugins have the same one", speed.empty() && e.eval("__i()") == "1048576", speed);
        printf("fflate: 1 MB unpacked in %.0f ms\n", ms(t0));
    }
    {
        // Text files (file://): in the folder of the file that asks, in the plugin's own folder.
        Engine e;
        const std::string main = dir + "/petpet/texts/index.ts";
        user_files[dir + "/petpet/texts/words.txt?text"] = "one\ntwo \"2\" \u2028 \xf0\x9f\x90\xbe\n\n";
        user_files[dir + "/petpet/data.bin?text"] = std::string("\0\xff\x10", 3);
        user_files[main] = "import a from 'file://words.txt'; import b from 'file://./words.txt?trim=false'; import c from 'file://../data.bin?base64'; import d from \"file://words.txt?minify\";"
                           "globalThis.__texts = JSON.stringify([a === 'one\\ntwo \"2\" \\u2028 \\u{1f43e}', b === a + '\\n\\n', c, d === a]);";
        const std::string err = e.module(modules.name(main), user_files[main]);
        check("a plugin with text files loads", err.empty(), err);
        const std::string got = e.eval("__texts");
        check("the text, without the empty end, whole, and as base64", got == "[true,true,\"AP8Q\",true]", got);
        for (const char* name : {"file://gone.txt", "file://../../purr/words.txt", "file:///etc/hostname"}) {
            const std::string no = e.module(modules.name(main + "." + std::to_string(strlen(name)) + ".ts"), std::string("import x from '") + name + "';");
            check(std::string("not there: ") + name, no.find("isn't in the plugin's folder") != std::string::npos, no);
        }
        const std::string no = e.module(modules.name("/elsewhere/two.ts"), "import x from 'file://words.txt';");
        check("a plugin in a single file has none, and is told why", no.find("only a plugin in a folder") != std::string::npos, no);
    }
    {
        // "@webpack/common" and "@webpack" have more for the user's plugins. What a plugin only looks for with a finder is there too.
        Engine e;
        const std::string finder = dir + "/petpet/more/find.ts", main = dir + "/petpet/more/index.ts";
        check("nothing of that is loaded at the start", e.eval("String(__cinder.commonForPlugins)") == "undefined");
        const std::string ours = e.module("plugins/one/index.js", "import * as common from '@webpack/common'; import { findStore } from '@webpack'; globalThis.__ours = ['lodash' in common, 'showToast' in common, findStore.name].join();");
        check("... and Cinder's own plugins don't get it", ours.empty() && e.eval("__ours") == "false,true,findStore" && e.eval("String(__cinder.commonForPlugins)") == "undefined", ours + e.eval("__ours"));
        const std::string err = e.module(modules.name(finder), "import { findStore, findByProps } from '@webpack'; globalThis.__found = [findStore('SortedGuildStore').getFlattenedGuildIds().length, findByProps('isSameDay', 'dateFormat').isSameDay(1, 2)].join();");
        check("a finder finds it for one of theirs", err.empty() && e.eval("__found") == "0,true", err + e.eval("__found"));
        const std::string other = e.module(modules.name(main), "import { lodash, showToast, ThemeStore } from '@webpack/common'; import * as own from '@webpack/common.js'; globalThis.__more = [lodash.clamp(9, 1, 5), typeof showToast, ThemeStore === own.ThemeStore].join();");
        check("... and it can import it", other.empty() && e.eval("__more") == "5,function,true", other + e.eval("__more"));
        for (const std::string from : {"@webpack/common", "@webpack"}) {
            const std::string wrong = userplugins::asked_names(e.module(modules.name(dir + "/petpet/more/" + (from == "@webpack" ? "w" : "c") + ".ts"), "import { notThere } from '" + from + "';"));
            check("... and what it doesn't have is missing in " + from, wrong.find("'notThere' in module '" + from + "'") != std::string::npos, wrong);
        }
        const std::string gone = e.module(modules.name(dir + "/petpet/more/gone.ts"), "import { x } from '@api/Gone';");
        check("a module that Cinder doesn't have", gone.find("Cinder has no module '@api/Gone'") != std::string::npos, gone);
        const std::string none = e.module(modules.name(dir + "/petpet/more/none.ts"), "import { x } from './nowhere'; import electron from 'electron';");
        check("a file that isn't there", none.find("no module 'user plugin") != std::string::npos, none);
        const std::string app = e.module(modules.name(dir + "/petpet/more/app.ts"), "import * as electron from 'electron'; globalThis.__app = typeof electron;");
        check("electron is Cinder's small one", app.empty() && e.eval("__app") == "object", app);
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
            if (missing != (user.eval("typeof " + n) == "undefined")) wrong += " " + n;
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
