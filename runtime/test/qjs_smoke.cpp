// Loads js/cinder.js, the boot modules and every built plugin (out/gen/plugins/<name>/index.js) in
// the QuickJS that Cinder embeds, with a stub __native, and reports each one that throws while it
// loads. The node tests run plugins in Node, which has APIs QuickJS lacks (Intl.DateTimeFormat,
// Intl.NumberFormat, ...), so a plugin can pass them and still fail to load in Cinder.
// Build and run: test\qjs_smoke.cmd (after build.cmd). Exit code 1 if anything failed to load.
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>
#include <algorithm>
#include "core/flux_slices.h"
#include "core/js_native.h"
extern "C" {
#include "quickjs.h"
}

static std::string g_root;   // runtime/

static bool read_file(const std::string& p, std::string& out) {
    std::ifstream f(p, std::ios::binary);
    if (!f) return false;
    std::stringstream ss; ss << f.rdbuf(); out = ss.str();
    return true;
}

// Embedded names map to disk: "js/..." under runtime/, "plugins/..." under runtime/out/gen/.
static std::string disk_path(const std::string& n) {
    if (n.rfind("plugins/", 0) == 0) return g_root + "out/gen/" + n;
    return g_root + n;
}

static char* normalize(JSContext* ctx, const char* base, const char* name, void*) {
    std::string n = name, b = base ? base : "", out;
    if (n.rfind("@", 0) == 0 || n.rfind("cinder", 0) == 0) {
        out = "js/" + n;
        if (out.size() < 3 || out.compare(out.size() - 3, 3, ".js") != 0) out += ".js";
    } else if (n.rfind("./", 0) == 0 || n.rfind("../", 0) == 0) {
        std::string p = b.substr(0, b.find_last_of('/') + 1) + n;
        if (p.size() < 3 || p.compare(p.size() - 3, 3, ".js") != 0) p += ".js";
        std::vector<std::string> parts; size_t i = 0;
        while (i <= p.size()) {
            size_t j = p.find('/', i); if (j == std::string::npos) j = p.size();
            std::string seg = p.substr(i, j - i);
            if (seg == "..") { if (!parts.empty()) parts.pop_back(); }
            else if (seg != "." && !(seg.empty() && !parts.empty())) parts.push_back(seg);
            i = j + 1;
        }
        for (size_t k = 0; k < parts.size(); k++) out += (k ? "/" : "") + parts[k];
    } else {
        out = n == "fflate" || n == "gifenc" ? "out/gen/lib/" + n + ".js" : n;   // (userplugins::shared_library())
    }
    char* r = (char*)js_malloc(ctx, out.size() + 1);
    memcpy(r, out.c_str(), out.size() + 1);
    return r;
}

static JSModuleDef* loader(JSContext* ctx, const char* name, void*) {
    std::string src;
    // generated into the bundle by tools/embed_js.py, not a file on disk
    if (!strcmp(name, "js/cinder/version.js")) src = "export const version = \"0.0.0\"; export const gitHash = \"smoke\";";
    else if (!read_file(disk_path(name), src)) { JS_ThrowReferenceError(ctx, "Cinder has no module '%s'", name); return nullptr; }
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(v)) return nullptr;
    JSModuleDef* m = (JSModuleDef*)JS_VALUE_GET_PTR(v);
    JS_FreeValue(ctx, v);
    return m;
}

static std::string exception_text(JSContext* ctx) {
    JSValue e = JS_GetException(ctx);
    std::string s;
    const char* m = JS_ToCString(ctx, e);
    if (m) { s = m; JS_FreeCString(ctx, m); }
    JSValue st = JS_GetPropertyStr(ctx, e, "stack");
    if (!JS_IsUndefined(st)) { const char* t = JS_ToCString(ctx, st); if (t) { s += "\n"; s += t; JS_FreeCString(ctx, t); } }
    JS_FreeValue(ctx, st);
    JS_FreeValue(ctx, e);
    return s;
}

static void run_jobs(JSContext* ctx) {
    JSContext* c;
    while (JS_ExecutePendingJob(JS_GetRuntime(ctx), &c) > 0) {}
}

// Returns "" when the module loaded, else the error.
static std::string eval_module(JSContext* ctx, const std::string& name, const std::string& src) {
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name.c_str(), JS_EVAL_TYPE_MODULE);
    if (JS_IsException(v)) return exception_text(ctx);
    run_jobs(ctx);
    std::string err;
    if (JS_PromiseState(ctx, v) == JS_PROMISE_REJECTED) {
        JS_Throw(ctx, JS_DupValue(ctx, JS_PromiseResult(ctx, v)));
        err = exception_text(ctx);
    }
    JS_FreeValue(ctx, v);
    return err;
}

// __native stub: every function returns undefined, except the few whose result shape cinder.js
// relies on while loading. Unknown names still resolve, so only engine gaps and plugin bugs throw.
static const char* kStub = R"JS(
globalThis.__native = new Proxy({
    now: () => Date.now(),
    pluginSettings: () => "{}",
    settingGet: () => undefined,
    pluginEnabled: () => false,
    dataLoad: () => "{}",
    nativeHelpers: () => "[]",
}, { get: (t, k) => k in t ? t[k] : () => undefined });
)JS";

// A time budget as core/js.cpp's (g_deadline, interrupt_handler): 0 is none.
static uint64_t g_deadline_ms = 0;
static uint64_t now_ms() {
    return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
static int interrupt_handler(JSContext*, void*) { return g_deadline_ms && now_ms() > g_deadline_ms; }

// core/js.cpp's js_on_stack, verbatim: whether a JS function is running below a native one.
static bool js_on_stack(JSContext* g_ctx) {
    for (int level = 0; level < 16; level++) {
        JSAtom a = JS_GetScriptOrModuleName(g_ctx, level);
        if (a != JS_ATOM_NULL) { JS_FreeAtom(g_ctx, a); return true; }
    }
    return false;
}
static JSValue on_stack_fn(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewBool(ctx, js_on_stack(ctx)); }

int main(int argc, char** argv) {
    g_root = argc > 1 ? argv[1] : ".";
    if (!g_root.empty() && g_root.back() != '/' && g_root.back() != '\\') g_root += "/";

    JSRuntime* rt = JS_NewRuntime();
    JS_SetMaxStackSize(rt, 256 * 1024);
    JS_SetModuleLoaderFunc(rt, normalize, loader, nullptr);
    JS_SetInterruptHandler(rt, interrupt_handler, nullptr);
    JSContext* ctx = JS_NewContext(rt);

    int failed = 0, loaded = 0;
    JSValue r = JS_Eval(ctx, kStub, strlen(kStub), "stub.js", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(r)) { printf("FAIL stub.js: %s\n", exception_text(ctx).c_str()); return 2; }
    JS_FreeValue(ctx, r);

    std::string core;
    if (!read_file(g_root + "js/cinder.js", core)) { printf("FAIL: no %sjs/cinder.js\n", g_root.c_str()); return 2; }
    r = JS_Eval(ctx, core.c_str(), core.size(), "js/cinder.js", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(r)) { printf("FAIL js/cinder.js: %s\n", exception_text(ctx).c_str()); return 1; }
    JS_FreeValue(ctx, r);

    // Same boot modules as core/js.cpp.
    const char* boot = "import \"cinder/collate\"; import \"cinder/url\"; import \"cinder/stores\"; import \"cinder/ui\"; import \"@api/MessageEvents\"; import \"@api/MessageAccessories\"; import \"@api/ChatButtons\"; import \"cinder/welcome\"; import \"cinder/offNotice\";";
    std::string e = eval_module(ctx, "js/boot.js", boot);
    if (!e.empty()) { printf("FAIL js/boot.js: %s\n", e.c_str()); failed++; }

    std::vector<std::string> names;
    std::error_code ec;
    for (const auto& d : std::filesystem::directory_iterator(g_root + "out/gen/plugins", ec))
        if (d.is_directory(ec) && std::filesystem::exists(d.path() / "index.js", ec)) names.push_back(d.path().filename().string());
    std::sort(names.begin(), names.end());
    if (names.empty()) { printf("FAIL: no plugins in %sout/gen/plugins (run build.cmd first)\n", g_root.c_str()); return 2; }

    for (const std::string& n : names) {
        std::string p = "plugins/" + n + "/index.js", src;
        read_file(disk_path(p), src);
        std::string err = eval_module(ctx, p, src);
        if (err.empty()) loaded++;
        else { failed++; printf("FAIL %s: %s\n", p.c_str(), err.c_str()); }
    }
    printf("%d plugin(s) loaded, %d failed (QuickJS %s)\n", loaded, failed, JS_GetVersion());

    // Hot reload (CINDER_JS_DIR, core/js.cpp dev_reload): each plugin's module evaluated twice more
    // under a new name must replace its plugin, never add a second one or throw a duplicate.
    auto js = [&](const char* code) {
        JSValue v = JS_Eval(ctx, code, strlen(code), "reload.js", JS_EVAL_TYPE_GLOBAL);
        std::string out;
        if (JS_IsException(v)) out = "!" + exception_text(ctx);
        else if (const char* t = JS_ToCString(ctx, v)) { out = t; JS_FreeCString(ctx, t); }
        JS_FreeValue(ctx, v);
        return out;
    };
    const std::string before = js("__cinder.plugins.map(p => p.name).join()");
    int reloaded = 0, reload_failed = 0;
    for (const std::string& n : names) {
        std::string p = "plugins/" + n + "/index.js", src;
        read_file(disk_path(p), src);
        for (int k = 1; k <= 2; k++) {
            js("__cinder.beginReload()");
            std::string err = eval_module(ctx, p + "?reload=" + std::to_string(k), src);
            std::string defined = js("__cinder.endReload()");
            if (!err.empty() || defined == "[]" || defined[0] == '!') {
                // A plugin that failed to load above fails here too; count it once.
                if (err.empty() || k == 1) { reload_failed++; printf("FAIL reload %s: %s %s\n", p.c_str(), defined.c_str(), err.c_str()); }
                break;
            }
            if (k == 2) reloaded++;
        }
    }
    const std::string after = js("__cinder.plugins.map(p => p.name).join()");
    if (after != before) { reload_failed++; printf("FAIL reload: the plugin list changed\n  before %s\n  after  %s\n", before.c_str(), after.c_str()); }
    printf("%d plugin(s) reloaded twice, %d failed\n", reloaded, reload_failed);
    failed += reload_failed;

    // A start() cut off by its time budget, as core/js.cpp's interrupt does it: uncatchable, so the
    // finally blocks that put back the owner and the busy set don't run, and __cinder.afterInterrupt
    // (which core/js.cpp calls at its next entry) has to. A plugin that never started may set no
    // timer that fires (cinder.js isOff), unless it is still marked busy.
    int interrupt_failed = 0;
    auto expect = [&](const char* what, const std::string& got, const char* want) {
        if (got != want) { interrupt_failed++; printf("FAIL interrupt: %s: got %s, want %s\n", what, got.c_str(), want); }
    };
    std::string err = eval_module(ctx, "plugins/smokeLooper/index.js",
        "import definePlugin from \"@utils/types\";\n"
        "export default definePlugin({ name: \"SmokeLooper\", description: \"\", authors: [], start() { for (;;) {} } });\n");
    if (!err.empty()) { interrupt_failed++; printf("FAIL interrupt: the test plugin: %s\n", err.c_str()); }
    js("__native.pluginEnabled = name => name === \"SmokeLooper\"; globalThis.fired = 0;");
    g_deadline_ms = now_ms() + 50;
    std::string cut = js("__cinder.syncOne(\"SmokeLooper\")");
    g_deadline_ms = 0;
    expect("start() was cut off", cut.rfind("!", 0) == 0 ? "cut off" : cut, "cut off");
    expect("before the reset, the owner is stale", js("String(__cinder.currentOwner())"), "SmokeLooper");
    js("__cinder.runAs(\"SmokeLooper\", () => setTimeout(() => { globalThis.fired++; }, 0))");
    js("__cinder.tick()");
    expect("before the reset, a timer of the plugin that never started fires (busy is stale)", js("String(fired)"), "1");
    js("__cinder.afterInterrupt()");
    expect("after the reset, no owner", js("String(__cinder.currentOwner())"), "null");
    expect("after the reset, no currentPlugin", js("String(__cinder.currentPlugin)"), "undefined");
    js("__cinder.runAs(\"SmokeLooper\", () => setTimeout(() => { globalThis.fired++; }, 0))");
    js("__cinder.tick()");
    expect("after the reset, its timer never fires", js("String(fired)"), "1");
    // One of the user's plugins whose handler is cut off 5 times within a minute is switched off.
    js("__cinder.beginUser()");
    err = eval_module(ctx, "plugins/smokeSlow/index.js",
        "import definePlugin from \"@utils/types\";\n"
        "export default definePlugin({ name: \"SmokeSlow\", description: \"\", authors: [], flux: { SMOKE_SLOW() { for (;;) {} } } });\n");
    if (!err.empty()) { interrupt_failed++; printf("FAIL interrupt: the slow test plugin: %s\n", err.c_str()); }
    js("__cinder.endUser(); __native.pluginEnabled = name => name === \"SmokeSlow\"; globalThis.cutOff = \"\"; __native.userPluginCut = name => { cutOff += name; return true; };");
    js("__cinder.syncOne(\"SmokeSlow\")");
    for (int i = 0; i < 5; i++) {
        expect("nothing before the fifth", js("cutOff"), "");
        g_deadline_ms = now_ms() + 20;
        js("__cinder.flux(\"SMOKE_SLOW\", \"{}\")");
        g_deadline_ms = 0;
        js("__cinder.afterInterrupt()");
    }
    expect("cut off 5 times: switched off", js("cutOff"), "SmokeSlow");
    js("__native.pluginEnabled = () => false; __cinder.syncOne(\"SmokeSlow\")");
    // js_on_stack: the reset waits while JS is on the stack (a JsScope opened by a native function
    // that JS called) and runs once the cut has unwound to native code.
    {
        JSValue g = JS_GetGlobalObject(ctx);
        JS_SetPropertyStr(ctx, g, "__onStack", JS_NewCFunction(ctx, on_stack_fn, "__onStack", 0));
        JS_FreeValue(ctx, g);
    }
    expect("js_on_stack from native code", js_on_stack(ctx) ? "true" : "false", "false");
    expect("js_on_stack from a native function JS called", js("String(__onStack())"), "true");
    expect("js_on_stack through native frames (Array.map, Reflect.apply)", js("String([1].map(() => Reflect.apply(__onStack, null, []))[0])"), "true");
    expect("js_on_stack in a module", eval_module(ctx, "plugins/smokeOnStack/index.js", "if (!__onStack()) throw new Error(\"not on the stack\");\n"), "");
    expect("js_on_stack after the calls returned", js_on_stack(ctx) ? "true" : "false", "false");
    // core/js_native.h: a C++ exception in one of Cinder's functions is an error in JavaScript, and Discord goes on.
    {
        JSValue g = JS_GetGlobalObject(ctx);
        JSCFunction* throws = [](JSContext*, JSValueConst, int, JSValueConst*) -> JSValue { throw std::length_error("smoke"); };
        JSCFunction* adds = [](JSContext* c, JSValueConst, int argc, JSValueConst*) -> JSValue { return JS_NewInt32(c, argc + 40); };
        JS_SetPropertyStr(ctx, g, "__adds", js_native(ctx, adds, "adds", 0));
        JS_SetPropertyStr(ctx, g, "__throws", js_native(ctx, throws, "throws", 0));
        JS_FreeValue(ctx, g);
    }
    expect("an exception in a native is caught in JavaScript", js("(() => { try { return __throws(); } catch (e) { return e.name + ' ' + __adds(1, 2); } })()"), "Error 42");
    printf("time budget interrupt: %s\n", interrupt_failed ? "FAILED" : "owner and busy plugins reset");
    failed += interrupt_failed;
    // READY handed over in slices (core/flux_slices.h, as core/js.cpp's JS thread does it) in this
    // QuickJS, with the real stores: every call (one JsScope, after which a waiting gateway rewrite
    // goes first) must be short, where the whole frame at once is one long call.
    int slices_failed = 0;
    {
        const char* gen = R"JS(
            globalThis.__logs = [];
            __native.log = (lvl, text) => { __logs.push(text); };
            (() => {
                const user = i => ({ id: String(100000000000000000n + BigInt(i)), username: "user" + i, global_name: "User " + i, avatar: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4", discriminator: "0", public_flags: 0 });
                const chan = (g, i) => ({ id: String(200000000000000000n + BigInt(g * 1000 + i)), type: 0, name: "channel-" + i, position: i, parent_id: "300000000000000000", topic: "a topic " + i, last_message_id: String(400000000000000000n + BigInt(i)), permission_overwrites: [{ id: "1", type: 0, allow: "0", deny: "1024" }] });
                const guilds = [];
                for (let g = 0; g < 99; g++) {
                    const channels = [], roles = [], emojis = [];
                    for (let k = 0; k < 95; k++) channels.push(chan(g, k));
                    for (let r = 0; r < 60; r++) roles.push({ id: String(500000000000000000n + BigInt(r)), name: "role" + r, color: 123456, permissions: "1234567", position: r });
                    for (let e = 0; e < 50; e++) emojis.push({ id: String(600000000000000000n + BigInt(e)), name: "emoji" + e, animated: false, available: true, roles: [] });
                    guilds.push({ id: String(700000000000000000n + BigInt(g)), properties: { name: "guild " + g, owner_id: "1" }, channels, roles, emojis, member_count: 1000 });
                }
                const users = [];
                for (let i = 0; i < 10000; i++) users.push(user(i));
                const entries = [];
                for (let i = 0; i < 9000; i++) entries.push({ id: String(200000000000000000n + BigInt(i)), last_message_id: String(400000000000000000n + BigInt(i)), mention_count: 0 });
                const merged_members = guilds.map((g, i) => [{ user_id: users[i].id, roles: [], nick: null }]);
                globalThis.__ready = JSON.stringify({ t: "READY", s: 1, op: 0, d: { v: 9, user: user(1), session_id: "x", guilds, users, private_channels: [], relationships: [], read_state: { entries, partial: false }, merged_members } });
            })();
            __ready
        )JS";
        std::string text = js(gen);
        auto call = [&](const char* fn, std::initializer_list<std::string> args) {
            JSValue g = JS_GetGlobalObject(ctx), c = JS_GetPropertyStr(ctx, g, "__cinder"), f = JS_GetPropertyStr(ctx, c, fn);
            std::vector<JSValue> argv;
            for (const std::string& a : args) argv.push_back(JS_NewStringLen(ctx, a.data(), a.size()));
            JSValue r = JS_Call(ctx, f, c, (int)argv.size(), argv.data());
            std::string out;
            if (JS_IsException(r)) { slices_failed++; printf("FAIL slices: %s threw: %s\n", fn, exception_text(ctx).c_str()); }
            else if (const char* t = JS_IsString(r) ? JS_ToCString(ctx, r) : nullptr) { out = t; JS_FreeCString(ctx, t); }
            run_jobs(ctx);
            for (JSValue& v : argv) JS_FreeValue(ctx, v);
            JS_FreeValue(ctx, r); JS_FreeValue(ctx, f); JS_FreeValue(ctx, c); JS_FreeValue(ctx, g);
            return out;
        };
        double longest = 0, total = 0;
        unsigned calls = 0, over5 = 0;
        std::string longest_fn;
        auto timed = [&](const char* fn, std::initializer_list<std::string> args) {
            auto t0 = std::chrono::steady_clock::now();
            std::string r = call(fn, args);
            double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            if (ms > longest) { longest = ms; longest_fn = fn; }
            over5 += ms > 5;
            total += ms;
            calls++;
            return r;
        };
        bool cut = text.size() >= kFluxSlicedFrameBytes && flux_in_slices("READY", text, timed, [] {});
        std::string sliced_log = js("__logs.filter(l => l.startsWith(\"stores: READY\")).join(\"|\")");
        auto t0 = std::chrono::steady_clock::now();
        call("flux", {"READY", text});
        double whole = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        std::string whole_log = js("__logs.filter(l => l.startsWith(\"stores: READY\")).pop()");
        printf("READY of %zu bytes: whole, one call of %.1f ms; in slices, %u calls, %u over 5 ms, the longest %.2f ms (%s; %.0f ms in all)\n",
               text.size(), whole, calls, over5, longest, longest_fn.c_str(), total);
        if (!cut) { slices_failed++; printf("FAIL slices: the READY did not cut\n"); }
        if (sliced_log != "stores: READY: 10000 users, 99 guilds, 9405 channels, 0 relationships") {
            slices_failed++;
            printf("FAIL slices: the stores after the slices: %s\n", sliced_log.c_str());
        }
        if (whole_log != sliced_log) { slices_failed++; printf("FAIL slices: whole: %s\n", whole_log.c_str()); }
        // Most calls take under a millisecond. The longest is one that QuickJS's cycle collection
        // (a pass over the whole heap, about 18 ms with these stores) landed in, which no slicing
        // shortens. Measured against the whole call, so a sanitizer build's slowdown cancels out.
        if (longest * 3 > whole) { slices_failed++; printf("FAIL slices: a call took %.1f ms\n", longest); }
    }
    failed += slices_failed;

    // The message menu (core/js.cpp js_message_menu) with every plugin on: one call for all of them gives what asking each
    // one gave, and one whose patch never ends is cut off by the time budget and loses only its own items.
    int menu_failed = 0;
    {
        auto menu_check = [&](const char* what, const std::string& got, const char* want) {
            if (got != want) { menu_failed++; printf("FAIL message menu: %s: got %s, want %s\n", what, got.c_str(), want); }
        };
        js("__native.log = () => {}; __native.pluginEnabled = n => n !== \"SmokeLooper\"; __cinder.sync(); __cinder.tick();"
           "globalThis.menuText = JSON.stringify({ id: \"100000000000000001\", channel_id: \"200000000000000001\", content: \"hello \".repeat(50), author: { id: \"300000000000000001\", username: \"alice\" }, embeds: [], attachments: [] });"
           "globalThis.menuNames = __cinder.plugins.map(p => p.name);"
           "globalThis.menuEach = () => \"[\" + menuNames.map(n => [n, __cinder.messageMenu(n, menuText)]).filter(m => m[1]).map(m => JSON.stringify({ plugin: m[0], ...JSON.parse(m[1]) })).join() + \"]\"");
        // A message action receives a fresh click ID on every build. Compare all
        // other fields, keep the order and fail if any temporary ID is reused.
        js(R"JS(globalThis.stableMenu = raw => {
                const groups = JSON.parse(raw), issued = new Set();
                for (const group of groups) for (const item of group.add) {
                    if (!/^c-action-[a-z0-9]+$/.test(item.id)) continue;
                    if (issued.has(item.id)) throw Error("duplicate temporary click ID");
                    issued.add(item.id);
                    item.id = "temporary:" + issued.size;
                }
                return JSON.stringify(groups);
            };)JS");
        menu_check("all at once as one by one", js("String(stableMenu(menuEach()) === stableMenu(__cinder.messageMenus(menuText)))"), "true");
        auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < 20; i++) js("menuNames.forEach(n => __cinder.messageMenu(n, menuText))");
        auto t1 = std::chrono::steady_clock::now();
        for (int i = 0; i < 20; i++) js("__cinder.messageMenus(menuText)");
        auto t2 = std::chrono::steady_clock::now();
        printf("message menu: %s of %s plugins have items; asked one by one %.2f ms, in one call %.2f ms\n",
               js("JSON.parse(__cinder.messageMenus(menuText)).length").c_str(), js("menuNames.length").c_str(),
               std::chrono::duration<double, std::milli>(t1 - t0).count() / 20, std::chrono::duration<double, std::milli>(t2 - t1).count() / 20);
        const std::string rest = js("stableMenu(menuEach())");
        // SmokeSlow already started the user-loading phase. This file must be staged too.
        js("__cinder.beginUser()");
        std::string err = eval_module(ctx, "plugins/smokeMenu/index.js",
            "import definePlugin from \"@utils/types\";\n"
            "export default definePlugin({ name: \"SmokeMenu\", description: \"\", authors: [], contextMenus: { message() { for (;;) {} } } });\n");
        if (!err.empty()) { js("__cinder.endUser('')"); menu_failed++; printf("FAIL message menu: the test plugin: %s\n", err.c_str()); }
        else menu_check("the test plugin registered", js("JSON.parse(__cinder.endUser()).map(p => p.name).join()"), "SmokeMenu");
        js("__cinder.sync()");
        g_deadline_ms = now_ms() + 300;
        std::string cut = js("__cinder.messageMenus(menuText)");
        g_deadline_ms = 0;
        menu_check("a patch that never ends is cut off", cut.rfind("!", 0) == 0 ? "cut off" : cut, "cut off");
        js("__cinder.afterInterrupt()");
        menu_check("the others keep their items", js("stableMenu(__cinder.messageMenusRest(menuText))") == rest ? "all" : "not all", "all");
    }
    failed += menu_failed;

    // cinder.js failing (core/js.cpp js_off): its context is freed, with what it made before it
    // threw, and the GC leaves the runtime nearly empty. Here the runtime is freed too: QuickJS
    // asserts (aborts) in JS_FreeRuntime if any value were still referenced.
    {
        JSRuntime* rt2 = JS_NewRuntime();
        JSContext* ctx2 = JS_NewContext(rt2);
        JSValue s2 = JS_Eval(ctx2, kStub, strlen(kStub), "stub.js", JS_EVAL_TYPE_GLOBAL);
        JS_FreeValue(ctx2, s2);
        std::string bad = core + "\nPromise.reject(new Error(\"smoke: pending\"));\nthrow new Error(\"smoke: cinder.js failed\");\n";
        JSValue r2 = JS_Eval(ctx2, bad.c_str(), bad.size(), "js/cinder.js", JS_EVAL_TYPE_GLOBAL);
        bool threw = JS_IsException(r2);
        if (threw) exception_text(ctx2);   // takes and frees the exception, as log_exception does
        JS_FreeValue(ctx2, r2);
        run_jobs(ctx2);
        JSMemoryUsage before{}, after{};
        JS_ComputeMemoryUsage(rt2, &before);
        JS_FreeContext(ctx2);
        JS_RunGC(rt2);
        JS_ComputeMemoryUsage(rt2, &after);
        printf("cinder.js failed: context freed, runtime memory %lld -> %lld bytes, %lld -> %lld objects\n",
               (long long)before.memory_used_size, (long long)after.memory_used_size, (long long)before.obj_count,
               (long long)after.obj_count);
        expect("a failing cinder.js throws", threw ? "true" : "false", "true");
        expect("its objects are freed with the context", after.obj_count == 0 ? "true" : "false", "true");
        expect("most of its memory too", after.memory_used_size * 4 < before.memory_used_size ? "true" : "false", "true");
        fflush(stdout);
        JS_FreeRuntime(rt2);   // aborts here if anything leaked
        printf("cinder.js failed: runtime freed cleanly\n");
    }
    fflush(stdout);   // no JS_FreeRuntime: its leak assert would abort, and the process ends anyway
    return failed ? 1 : 0;
}
