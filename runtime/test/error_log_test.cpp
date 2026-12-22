// core/error_log.h with js/cinder.js in the QuickJS that Cinder embeds: whatever a plugin does to globalThis.__cinder, the
// text of its errors stays out of the log. sh test/error_log_test.sh (from runtime, after a build).
#include "core/error_log.h"
#include <cstdio>
#include <fstream>
#include <sstream>

static int bad = 0, all = 0;
static void check(const char* what, const std::string& got, const std::string& want) {
    all++;
    if (got == want) return;
    bad++;
    printf("FAIL %s\n    got  %s\n    want %s\n", what, got.c_str(), want.c_str());
}

int main() {
    JSRuntime* rt = JS_NewRuntime();
    JSContext* ctx = JS_NewContext(rt);
    ErrorLog log;
    auto run = [&](const std::string& code, const char* name) { return JS_Eval(ctx, code.c_str(), code.size(), name, JS_EVAL_TYPE_GLOBAL); };
    // What the log gets when `code` throws; "" when it doesn't.
    auto thrown = [&](const std::string& code) {
        JSValue r = run(code, "user plugin 1 of 2");
        std::string out;
        if (JS_IsException(r)) {
            JSValue e = JS_GetException(ctx);
            out = log.line(ctx, e, false);
            JS_FreeValue(ctx, e);
        }
        JS_FreeValue(ctx, r);
        return out;
    };
    check("before cinder.js has run, the whole error", thrown("throw new Error('our own')").substr(0, 16), "Error: our own  ");

    JS_FreeValue(ctx, run("globalThis.__native = new Proxy({ now: () => Date.now(), pluginSettings: () => '{}', dataLoad: () => '{}', "
                          "nativeHelpers: () => '[]' }, { get: (t, k) => k in t ? t[k] : () => undefined });", "stub.js"));
    std::ifstream f("js/cinder.js", std::ios::binary);
    std::stringstream core;
    core << f.rdbuf();
    JSValue r = run(core.str(), "js/cinder.js");
    check("cinder.js runs", JS_IsException(r) ? "no" : "yes", "yes");
    JS_FreeValue(ctx, r);
    log.core_ran(ctx);

    const std::string error = "throw new TypeError('alice wrote this')", want = "TypeError\n    at user plugin 1 of 2:1";
    check("an error's text stays out", thrown(error), want);
    check("... with another errorText", thrown("__cinder.errorText = e => e.message; " + error), want);
    check("... with another __cinder", thrown("globalThis.__cinder = { errorText: e => e.message }; " + error), want);
    check("... with a __cinder that is no object", thrown("globalThis.__cinder = 1; " + error), want);
    check("... without __cinder", thrown("delete globalThis.__cinder; " + error), want);
    check("a text that is thrown", thrown("throw 'alice wrote this'"), "(a text)");
    check("an error that throws when it is read",
          std::to_string(thrown("throw new Proxy(new Error('alice'), { get() { throw new Error('alice'); } })").find("alice") == std::string::npos), "1");

    ErrorLog none;   // cinder.js without errorText
    none.core_ran(ctx);
    JSValue e = JS_NewString(ctx, "alice wrote this");
    check("nothing to read it with", none.line(ctx, e, false), "an error that can't be read");
    JS_FreeValue(ctx, e);
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;   // the runtime isn't freed: the log keeps errorText
}
