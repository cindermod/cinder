// A big account whose Discord signs in ten times in one session: each READY (14 MB) still gets the plugins' changes, within
// the memory core/js_memory.h gives JavaScript. The real cinder.js and stores, in the QuickJS that Cinder embeds. A READY goes
// both ways, as core/js.cpp takes it: the rewrite before Discord gets it (intercept), then in slices to the stores
// (core/flux_slices.h). While they read it, Discord asks for the rewrite once more, as it can on Linux when another event came
// between its two looks at a READY, or everywhere when it signs in twice in a row. The account is made up in
// test/sign_in_memory_test.js. Built and run by test/sign_in_memory_test.sh.
#include <chrono>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include "core/flux_slices.h"
#include "core/js_memory.h"

#ifdef __SANITIZE_ADDRESS__   // (twenty times as slow, and it counts memory in another way)
constexpr int kTimes = 2;
#else
constexpr int kTimes = 10;
#endif
static int g_bad = 0;
static void check(const std::string& what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what.c_str()); g_bad += !pass; }
static std::string file(const char* name) {
    std::ifstream f(name, std::ios::binary);
    std::stringstream ss; ss << f.rdbuf();
    return ss.str();
}
static char* normalize(JSContext* ctx, const char*, const char* name, void*) {
    std::string out = name;
    if (out[0] == '@' || out.rfind("cinder", 0) == 0) out = "js/" + out;
    if (out.size() < 3 || out.compare(out.size() - 3, 3, ".js") != 0) out += ".js";
    return js_strdup(ctx, out.c_str());
}
static JSModuleDef* loader(JSContext* ctx, const char* name, void*) {
    const std::string src = strcmp(name, "js/cinder/version.js") ? file(name) : "export const version = \"0.0.0\"; export const gitHash = \"test\";";
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(v)) return nullptr;
    JSModuleDef* m = (JSModuleDef*)JS_VALUE_GET_PTR(v);
    JS_FreeValue(ctx, v);
    return m;
}
static std::string text_of(JSContext* ctx, JSValue v) {   // (frees v)
    std::string out;
    size_t n = 0;
    if (JS_IsException(v)) {
        v = JS_GetException(ctx);
        const char* t = JS_ToCString(ctx, v);
        check(std::string("no error: ") + (t ? t : "?"), false);
        JS_FreeCString(ctx, t);
    } else if (const char* t = JS_ToCStringLen(ctx, &n, v)) { out.assign(t, n); JS_FreeCString(ctx, t); }
    else return text_of(ctx, JS_EXCEPTION);
    JS_FreeValue(ctx, v);
    return out;
}
static void jobs(JSContext* ctx) { JSContext* c; while (JS_ExecutePendingJob(JS_GetRuntime(ctx), &c) > 0) { } }
static std::string eval(JSContext* ctx, const std::string& src, int how = JS_EVAL_TYPE_GLOBAL) {
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), "test.js", how);
    jobs(ctx);
    if (how == JS_EVAL_TYPE_MODULE && JS_PromiseState(ctx, v) == JS_PROMISE_REJECTED) v = JS_Throw(ctx, JS_PromiseResult(ctx, v));
    return text_of(ctx, v);
}
static JSContext* g_ctx;   // the measured one
static std::string call(const char* fn, std::initializer_list<std::string> args) {   // core/js.cpp call_cinder
    JSValue g = JS_GetGlobalObject(g_ctx), c = JS_GetPropertyStr(g_ctx, g, "__cinder"), f = JS_GetPropertyStr(g_ctx, c, fn);
    std::vector<JSValue> argv;
    for (const std::string& a : args) argv.push_back(JS_NewStringLen(g_ctx, a.data(), a.size()));
    std::string out = text_of(g_ctx, JS_Call(g_ctx, f, c, (int)argv.size(), argv.data()));
    for (JSValue& v : argv) JS_FreeValue(g_ctx, v);
    JS_FreeValue(g_ctx, f); JS_FreeValue(g_ctx, c); JS_FreeValue(g_ctx, g);
    jobs(g_ctx);
    return out == "undefined" ? "" : out;
}
static JSValue failed(JSContext* ctx, JSValueConst, int, JSValueConst* a) {   // an error in the log
    const char* t = JS_ToCString(ctx, a[0]);
    check(std::string("no error: ") + (t ? t : "?"), false);
    JS_FreeCString(ctx, t);
    return JS_UNDEFINED;
}
static size_t in_use(JSRuntime* rt) { JSMemoryUsage u; JS_ComputeMemoryUsage(rt, &u); return u.malloc_size >> 20; }

int main() {
    JSRuntime* maker_rt = JS_NewRuntime();
    JSContext* maker = JS_NewContext(maker_rt);
    eval(maker, file("test/sign_in_memory_test.js") + "\n0");

    JSRuntime* rt = JS_NewRuntime();
    JS_SetMaxStackSize(rt, 256 * 1024);
    JS_SetMemoryLimit(rt, JsMemory::kLimit);
    JS_SetModuleLoaderFunc(rt, normalize, loader, nullptr);
    g_ctx = JS_NewContext(rt);
    JSValue g = JS_GetGlobalObject(g_ctx);
    JS_SetPropertyStr(g_ctx, g, "failed", JS_NewCFunction(g_ctx, failed, "failed", 1));
    JS_FreeValue(g_ctx, g);
    eval(g_ctx, R"JS(globalThis.clock = 1_700_000_000_000;
        globalThis.__native = new Proxy({ now: () => clock, pluginSettings: () => "{}", settingGet: () => undefined, pluginEnabled: () => false,
            dataLoad: () => "{}", nativeHelpers: () => "[]", log: (how, text) => { if (how === "error") failed(text); } },
            { get: (t, k) => k in t ? t[k] : () => undefined }); 0)JS");
    eval(g_ctx, file("js/cinder.js") + "\n;0");
    // What a plugin does that shows hidden channels.
    eval(g_ctx, R"JS(import "cinder/stores"; import { addGatewayInterceptor } from "@api/Gateway";
        addGatewayInterceptor("READY", d => {
            for (const g of d.guilds) for (const c of g.channels) for (const o of c.permission_overwrites) if (o.deny === "1024") o.deny = "0";
            return d;
        });)JS", JS_EVAL_TYPE_MODULE);

    JsMemory memory;
    uint64_t now = 1;
    size_t left = 0;
    int said = 0;
    for (int k = 0; k < kTimes; k++) {
        const std::string frame = eval(maker, "ready()");
        const size_t before = in_use(rt);
        const auto t0 = std::chrono::steady_clock::now();
        const std::string shown = call("intercept", {"READY", frame});
        const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        const bool changed = shown.size() > frame.size() * 9 / 10 && frame.find("\"1024\"") != frame.npos && shown.find("\"1024\"") == shown.npos;
        // (the most there is at once: the old stores, the READY they are about to read, and its rewrite)
        bool begun = false;
        std::string again;
        flux_in_slices("READY", changed ? shown : frame, [&](const char* fn, std::initializer_list<std::string> args) {
            if (!begun && !strcmp(fn, "fluxStep")) { begun = true; again = call("intercept", {"READY", frame}); }
            return call(fn, args);
        }, [] {});
        char line[160];
        snprintf(line, sizeof line, "sign-in %d: READY (%.1f MB) has the plugin's change, with %zu MB in use before (%.0f ms)", k + 1, (double)frame.size() / 1e6, before, ms);
        check(line, changed);
        check("  and so does the same one asked for again while the stores read it", changed && again == shown);
        const std::string code = "meanwhile(" + std::to_string(k) + ")";
        JSValue list = JS_Eval(maker, code.c_str(), code.size(), "test.js", JS_EVAL_TYPE_GLOBAL);
        for (uint32_t i = 0;; i += 2) {
            JSValue type = JS_GetPropertyUint32(maker, list, i);
            if (JS_IsUndefined(type)) break;
            const std::string name = text_of(maker, type);
            call("flux", {name, text_of(maker, JS_GetPropertyUint32(maker, list, i + 1))});
        }
        JS_FreeValue(maker, list);
        for (int minute = 0; minute < 20; minute++) {   // (those not heard of for long are forgotten, 500 a time)
            eval(g_ctx, "clock += 60000; 0");
            call("tick", {});
            memory.look(rt, now += JsMemory::kEveryMs, &left);
            said += left != 0;
        }
    }
    printf("     %s\n", call("storeSizes", {}).c_str());
    check("the log doesn't say that the plugins are near the limit", said == 0);
    fflush(stdout);
    _Exit(g_bad != 0);   // (nothing is freed: the process ends)
}
