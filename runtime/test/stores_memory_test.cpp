// What the plugin stores (js/cinder/stores.js) cost and how far they grow, in the QuickJS that Cinder embeds with
// the limits core/js.cpp gives it (core/js_memory.h). The made-up days of events and the checks are in test/stores_memory_test.js.
// Built and run by test/stores_memory_test.sh.
#include <chrono>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include "core/js_memory.h"

static std::string g_root;   // runtime/

static bool read_file(const std::string& p, std::string& out) {
    std::ifstream f(p, std::ios::binary);
    if (!f) return false;
    std::stringstream ss; ss << f.rdbuf(); out = ss.str();
    return true;
}
static char* normalize(JSContext* ctx, const char*, const char* name, void*) {
    std::string out = name;
    if (out[0] == '@' || out.rfind("cinder", 0) == 0) out = "js/" + out;
    if (out.size() < 3 || out.compare(out.size() - 3, 3, ".js") != 0) out += ".js";
    return js_strdup(ctx, out.c_str());
}
static JSModuleDef* loader(JSContext* ctx, const char* name, void*) {
    std::string src;
    if (!strcmp(name, "js/cinder/version.js")) src = "export const version = \"0.0.0\"; export const gitHash = \"test\";";
    else if (!read_file(g_root + name, src)) { JS_ThrowReferenceError(ctx, "Cinder has no module '%s'", name); return nullptr; }
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(v)) return nullptr;
    JSModuleDef* m = (JSModuleDef*)JS_VALUE_GET_PTR(v);
    JS_FreeValue(ctx, v);
    return m;
}
static bool failed(JSContext* ctx, JSValue v, const char* what) {
    if (!JS_IsException(v)) return false;
    JSValue e = JS_GetException(ctx), st = JS_GetPropertyStr(ctx, e, "stack");
    const char *m = JS_ToCString(ctx, e), *t = JS_ToCString(ctx, st);
    printf("FAIL %s: %s\n%s\n", what, m ? m : "?", t ? t : "");
    JS_FreeCString(ctx, m); JS_FreeCString(ctx, t); JS_FreeValue(ctx, st); JS_FreeValue(ctx, e);
    return true;
}
static bool run(JSContext* ctx, const std::string& name, const std::string& src, int how) {
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name.c_str(), how);
    if (failed(ctx, v, name.c_str())) return false;
    JSContext* c;
    while (JS_ExecutePendingJob(JS_GetRuntime(ctx), &c) > 0) { }
    bool ok = true;
    if (JS_PromiseState(ctx, v) == JS_PROMISE_REJECTED) {
        JS_Throw(ctx, JS_PromiseResult(ctx, v));
        ok = !failed(ctx, JS_EXCEPTION, name.c_str());
    }
    JS_FreeValue(ctx, v);
    return ok;
}

static int g_failed = 0;
static JSValue print(JSContext* ctx, JSValueConst, int, JSValueConst* a) {
    const char* s = JS_ToCString(ctx, a[0]);
    if (s) puts(s);
    if (s && !strncmp(s, "FAIL", 4)) g_failed++;
    JS_FreeCString(ctx, s);
    fflush(stdout);
    return JS_UNDEFINED;
}
static JSValue used(JSContext* ctx, JSValueConst, int, JSValueConst*) {   // after a collection, in bytes
    JSRuntime* rt = JS_GetRuntime(ctx);
    JS_RunGC(rt);
    JSMemoryUsage u;
    JS_ComputeMemoryUsage(rt, &u);
    return JS_NewInt64(ctx, u.malloc_size);
}
static JSValue ms(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return JS_NewFloat64(ctx, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count());
}

int main(int argc, char** argv) {
    g_root = argc > 1 ? argv[1] : "./";
    if (g_root.back() != '/') g_root += "/";
    JSRuntime* rt = JS_NewRuntime();
    JS_SetMaxStackSize(rt, 256 * 1024);
    JS_SetMemoryLimit(rt, JsMemory::kLimit);
    JS_SetModuleLoaderFunc(rt, normalize, loader, nullptr);
    JSContext* ctx = JS_NewContext(rt);
    JSValue g = JS_GetGlobalObject(ctx);
    JS_SetPropertyStr(ctx, g, "print", JS_NewCFunction(ctx, print, "print", 1));
    JS_SetPropertyStr(ctx, g, "used", JS_NewCFunction(ctx, used, "used", 0));
    JS_SetPropertyStr(ctx, g, "ms", JS_NewCFunction(ctx, ms, "ms", 0));
    JS_FreeValue(ctx, g);
    std::string core, test;
    const std::string file = argc > 2 ? argv[2] : g_root + "test/stores_memory_test.js";
    if (!read_file(g_root + "js/cinder.js", core) || !read_file(file, test)) { puts("FAIL: a file is missing"); return 2; }
    const char* native = R"JS(
globalThis.clock = 1_700_000_000_000;
globalThis.__native = new Proxy({
    now: () => clock, pluginSettings: () => "{}", settingGet: () => undefined, pluginEnabled: () => false,
    dataLoad: () => "{}", nativeHelpers: () => "[]", log: (how, text) => { if (how === "error") print("FAIL logged: " + text); },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
)JS";
    if (!run(ctx, "native.js", native, JS_EVAL_TYPE_GLOBAL) || !run(ctx, "js/cinder.js", core, JS_EVAL_TYPE_GLOBAL)) return 1;
    if (!run(ctx, "stores_memory_test.js", test, JS_EVAL_TYPE_MODULE)) return 1;
    return g_failed ? 1 : 0;   // (the runtime isn't freed: the process ends)
}
