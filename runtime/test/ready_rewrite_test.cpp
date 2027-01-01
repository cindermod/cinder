// The rewrite of a big account's READY, with Cinder's cinder.js, the built plugins and the QuickJS that Cinder embeds, on made-up
// accounts (test/ready_accounts.js): how long it takes and where the time goes (Discord waits for it, and core/js.cpp ends it
// after kGatewayReadyBudgetMs), and that the text is the same whether it is written anew or only where it changed. Built and run by test/ready_rewrite_test.sh; arguments for bigReady() as JSON may follow the
// folder, e.g. '{"overwrites":25}'.
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include "core/json_parts.h"
extern "C" {
#include "quickjs.h"
}

#ifdef __SANITIZE_ADDRESS__   // (many times as slow)
constexpr int kOddAccounts = 20;
#else
constexpr int kOddAccounts = 300;
#endif
static std::string g_root;   // runtime/
static int g_bad = 0;
static void check(const std::string& what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what.c_str()); g_bad += !pass; }
static bool read_file(const std::string& p, std::string& out) {
    std::ifstream f(p, std::ios::binary);
    if (!f) return false;
    std::stringstream ss; ss << f.rdbuf(); out = ss.str();
    return true;
}
static char* normalize(JSContext* ctx, const char* base, const char* name, void*) {   // core/js.cpp's module_normalize
    std::string out = name;
    if (out[0] == '@' || out.rfind("cinder", 0) == 0) out = "js/" + out;
    else if (out == "fflate" || out == "gifenc") out = "out/gen/lib/" + out;   // (userplugins::shared_library())
    else if (out[0] == '.') out = (std::filesystem::path(base).parent_path() / out).lexically_normal().generic_string();
    if (out.size() < 3 || out.compare(out.size() - 3, 3, ".js") != 0) out += ".js";
    return js_strdup(ctx, out.c_str());
}
static JSModuleDef* loader(JSContext* ctx, const char* name, void*) {
    std::string src, n = name;
    if (n == "js/cinder/version.js") src = "export const version = \"0.0.0\"; export const gitHash = \"test\";";
    else if (!read_file(g_root + (n.rfind("plugins/", 0) == 0 ? "out/gen/" : "") + n, src)) { JS_ThrowReferenceError(ctx, "no module '%s'", name); return nullptr; }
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
        JSValue st = JS_GetPropertyStr(ctx, v, "stack");
        const char *t = JS_ToCString(ctx, v), *s = JS_ToCString(ctx, st);
        check(std::string("no error: ") + (t ? t : "?") + "\n" + (s ? s : ""), false);
        JS_FreeCString(ctx, t); JS_FreeCString(ctx, s); JS_FreeValue(ctx, st);
    } else if (const char* t = JS_ToCStringLen(ctx, &n, v)) { out.assign(t, n); JS_FreeCString(ctx, t); }
    JS_FreeValue(ctx, v);
    return out;
}
static std::string eval(JSContext* ctx, const std::string& src, const char* name = "test.js", int how = JS_EVAL_TYPE_GLOBAL) {
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name, how);
    JSContext* c;
    while (JS_ExecutePendingJob(JS_GetRuntime(ctx), &c) > 0) { }
    if (how == JS_EVAL_TYPE_MODULE && JS_PromiseState(ctx, v) == JS_PROMISE_REJECTED) v = JS_Throw(ctx, JS_PromiseResult(ctx, v));
    return text_of(ctx, v);
}
// This thread's own time: other programs on the computer don't count.
static double now_ms() { timespec t; clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static JSValue ms(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewFloat64(ctx, now_ms()); }
static JSValue print(JSContext* ctx, JSValueConst, int, JSValueConst* a) {
    const char* s = JS_ToCString(ctx, a[0]);
    printf("     %s\n", s ? s : "?");
    JS_FreeCString(ctx, s);
    return JS_UNDEFINED;
}
static uint64_t g_looks = 0;
static int interrupted(JSRuntime*, void*) { g_looks++; return std::chrono::steady_clock::now().time_since_epoch().count() == 0; }   // (asks the clock, as core/js.cpp's)

int main(int argc, char** argv) {
    g_root = argc > 1 ? argv[1] : "./";
    if (g_root.back() != '/') g_root += "/";
    const std::string options = argc > 2 ? argv[2] : "{}";
    std::string accounts, core;
    if (!read_file(g_root + "test/ready_accounts.js", accounts) || !read_file(g_root + "js/cinder.js", core)) { puts("FAIL: a file is missing"); return 2; }
    std::string frame;
    {
        JSRuntime* rt = JS_NewRuntime();
        JSContext* maker = JS_NewContext(rt);
        eval(maker, accounts + "\n;0");
        frame = eval(maker, "bigReady(" + options + ")");
        JS_FreeContext(maker);
        JS_FreeRuntime(rt);
    }

    JSRuntime* rt = JS_NewRuntime();
    JS_SetMaxStackSize(rt, 256 * 1024);
    JS_SetMemoryLimit(rt, 512u * 1024 * 1024);
    JS_SetModuleLoaderFunc(rt, normalize, loader, nullptr);
    JS_SetInterruptHandler(rt, (JSInterruptHandler*)interrupted, nullptr);
    JSContext* ctx = JS_NewContext(rt);
    JSValue g = JS_GetGlobalObject(ctx);
    JS_SetPropertyStr(ctx, g, "ms", JS_NewCFunction(ctx, ms, "ms", 0));
    JS_SetPropertyStr(ctx, g, "print", JS_NewCFunction(ctx, print, "print", 1));
    JS_FreeValue(ctx, g);
    // spent: ms per part of a rewrite. JSON inside a handler counts as the handler's.
    eval(ctx, R"JS(
globalThis.on = new Set(); globalThis.spent = {}; globalThis.inside = 0;
globalThis.timed = (part, fn) => function (...a) {
    if (inside) return fn.apply(this, a);
    inside++;
    const t = ms();
    try { return fn.apply(this, a); } finally { inside--; spent[part] = (spent[part] ?? 0) + ms() - t; }
};
JSON.parse = timed("JSON.parse", JSON.parse); JSON.stringify = timed("JSON.stringify", JSON.stringify);
globalThis.__native = new Proxy({
    now: () => 1_700_000_000_000, pluginSettings: () => "{}", settingGet: () => undefined, pluginEnabled: name => on.has(name),
    dataLoad: () => "{}", nativeHelpers: () => "[]", log: (how, text) => { if (how === "error") print("logged: " + text); },
}, { get: (t, k) => k in t ? t[k] : () => undefined }); 0)JS");
    eval(ctx, core + "\n;0", "js/cinder.js");
    eval(ctx, "import \"cinder/collate\"; import \"cinder/url\"; import \"cinder/stores\"; import \"cinder/ui\"; import \"@api/MessageEvents\";", "js/boot.js", JS_EVAL_TYPE_MODULE);
    std::vector<std::string> names;
    for (const auto& d : std::filesystem::directory_iterator(g_root + "out/gen/plugins"))
        if (std::filesystem::exists(d.path() / "index.js")) names.push_back(d.path().filename().string());
    std::sort(names.begin(), names.end());
    for (const std::string& n : names) {
        std::string src, p = "plugins/" + n + "/index.js";
        read_file(g_root + "out/gen/" + p, src);
        eval(ctx, src, p.c_str(), JS_EVAL_TYPE_MODULE);
    }
    eval(ctx, "for (const p of __cinder.plugins) if (p.gateway?.READY) p.gateway.READY = timed(p.name, p.gateway.READY); 0");

    auto call = [&](const char* fn, const std::string& text) {   // core/js.cpp call_cinder: a text goes in and one comes out
        JSValue gl = JS_GetGlobalObject(ctx), c = JS_GetPropertyStr(ctx, gl, "__cinder"), f = JS_GetPropertyStr(ctx, c, fn);
        JSValue args[2] = {JS_NewStringLen(ctx, text.data(), text.size()), JS_NewString(ctx, "READY")};
        const bool typed = std::string_view(fn) != "partsDone";
        if (typed) std::swap(args[0], args[1]);
        std::string out = text_of(ctx, JS_Call(ctx, f, c, typed ? 2 : 1, args));
        JS_FreeValue(ctx, args[0]); JS_FreeValue(ctx, args[1]); JS_FreeValue(ctx, f); JS_FreeValue(ctx, c); JS_FreeValue(ctx, gl);
        return out;
    };
    auto turn_on = [&](const std::string& which) { eval(ctx, "on.clear(); for (const n of " + which + ") on.add(n); __cinder.sync(); __cinder.tick(); 0"); };
    const bool has_parts = eval(ctx, "typeof __cinder.interceptParts") == "function";   // (else a cinder.js from before, to compare with)
    unsigned in_parts = 0;
    auto in_place = [&](const std::string& text) {   // core/js.cpp cinder_js_gateway_rewrite
        std::string answer = call(has_parts ? "interceptParts" : "intercept", text), whole;
        if (answer.rfind("PARTS", 0) != 0) return answer;
        in_parts++;
        const bool put = json_parts::put(text, std::string_view(answer).substr(5), &whole);
        call("partsDone", put ? "1" : "");
        return put ? whole : "(no clear place)";
    };
    struct Took { double all = 1e9, parse = 0, hidden = 0, stringify = 0; std::string text; };
    auto rewrite = [&](const std::string& which) {
        turn_on(which);
        Took best;
        std::string split;
        for (int i = 0; i < 5; i++) {
            eval(ctx, "spent = {}; 0");
            const double t0 = now_ms();
            best.text = in_place(frame);
            const double took = now_ms() - t0;
            if (took >= best.all) continue;
            best.all = took;
            split = eval(ctx, "Object.entries(spent).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(\", \")");
            best.parse = std::stod(eval(ctx, "spent[\"JSON.parse\"] ?? 0"));
            best.stringify = std::stod(eval(ctx, "spent[\"JSON.stringify\"] ?? 0"));
            best.hidden = std::stod(eval(ctx, "spent.ShowHiddenChannels ?? 0"));
        }
        printf("     %-52s %7.1f ms (%s)\n", which.c_str(), best.all, split.c_str());
        return best;
    };
    const std::string three = "[\"Experiments\", \"FakeNitro\", \"ShowHiddenChannels\"]";   // (those with a gateway handler for READY)
    printf("     READY of %.1f MB, the best of 5, this thread's time\n", frame.size() / 1e6);
    rewrite("[\"FakeNitro\"]");
    rewrite("[\"ShowHiddenChannels\"]");
    const Took t = rewrite(three);
    check("written anew it is the same READY", t.text.size() > frame.size() && t.text == call("intercept", frame));
    eval(ctx, "on.clear(); __cinder.sync(); 0");
    call("flux", frame);
    puts("     signing in again, with this account in the stores");
    rewrite(three);
    // Compared with the time that reading the text takes, as that says how fast this computer is.
    check("ShowHiddenChannels takes less time than reading READY", t.hidden > 0 && t.hidden < t.parse);
    check("and so does writing what changed", t.stringify < t.parse);

    // Odd little accounts, with something long in each so that it counts as big.
    turn_on(three);
    eval(ctx, accounts + "\n;0");
    in_parts = 0;
    unsigned all = 0, same = 0;
    for (int i = 0; i < kOddAccounts; i++) {
        const std::string text = eval(ctx, "(() => { const e = oddAccount(" + std::to_string(i) + ").find(e => e[0] === \"READY\"); return JSON.stringify({ t: \"READY\", s: 1, op: 0, d: { ...e[1], long: \"-\".repeat(1 << 19) } }); })()");
        const std::string anew = call("intercept", text);
        all++;
        same += anew.size() > 1000 && in_place(text) == anew;
    }
    printf("     %u of %u odd accounts, %u of them written in place\n", same, all, in_parts);
    check("odd accounts: the same text either way", same == all && (in_parts == all || !has_parts));
    fflush(stdout);
    _Exit(g_bad != 0);   // (nothing is freed: the process ends)
}
