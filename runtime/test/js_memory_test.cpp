// core/js_memory.h in the QuickJS that Cinder embeds: with much in use, garbage in cycles must not fill the rest.
#include "core/js_memory.h"
#include <cstdio>
#include <cstring>

static int bad = 0;
static void check(const char* what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what); bad += !pass; }

// 370 MB that stay (as many large stores), then 40 MB a minute of objects that point at each other and are let go.
// Returns the minutes until an allocation failed (30: none did).
static int minutes(bool look, int* said) {
    JSRuntime* rt = JS_NewRuntime();
    JS_SetMemoryLimit(rt, JsMemory::kLimit);
    JSContext* ctx = JS_NewContext(rt);
    auto run = [&](const char* code) {
        JSValue v = JS_Eval(ctx, code, strlen(code), "test.js", JS_EVAL_TYPE_GLOBAL);
        const bool ok = !JS_IsException(v);
        JS_FreeValue(ctx, v);
        if (!ok) JS_FreeValue(ctx, JS_GetException(ctx));
        return ok;
    };
    JsMemory memory;
    size_t left = 0;
    int m = 0;
    *said = 0;
    if (run("globalThis.kept = []; for (let i = 0; i < 370 * 8; i++) kept.push(new ArrayBuffer(131072)); 1")) {
        JSMemoryUsage u;
        JS_ComputeMemoryUsage(rt, &u);
        JS_SetGCThreshold(rt, (size_t)u.malloc_size / 2 * 3);   // (as if it had just collected: where that was last is chance)
        for (; m < 30; m++) {
            if (look && memory.look(rt, 1000 + (uint64_t)m * JsMemory::kEveryMs, &left) && left) ++*said;
            if (!run("for (let i = 0; i < 40 * 8; i++) { const a = { b: new ArrayBuffer(131072) }; a.self = a; } 1")) break;
        }
    }
    // a second big store: what is left after a collection is near the limit now
    if (look && m == 30) {
        run("for (let i = 0; i < 60 * 8; i++) kept.push(new ArrayBuffer(131072)); 1");
        for (int k = 0; k < 3; k++) {
            run("for (let i = 0; i < 30 * 8; i++) { const a = { b: new ArrayBuffer(131072) }; a.self = a; } 1");
            if (memory.look(rt, 1000 + (uint64_t)(31 + k) * JsMemory::kEveryMs, &left) && left) { ++*said; printf("     said at %zu MB\n", left >> 20); }
        }
    }
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    return m;
}

int main() {
    int said = 0;
    const int without = minutes(false, &said), with = minutes(true, &said);
    printf("     370 MB in use and 40 MB of garbage a minute: out of memory after %d minute(s) without, %s with\n", without, with == 30 ? "never" : "too");
    check("(it is the case that fails without)", without < 5);
    check("the garbage is collected before the limit", with == 30);
    check("the log is told once, and only when what is in use is near the limit", said == 1);

    JSRuntime* rt = JS_NewRuntime();
    JsMemory memory;
    size_t left;
    const size_t before = JS_GetGCThreshold(rt);
    check("a small runtime keeps its own point", memory.look(rt, 5, &left) && JS_GetGCThreshold(rt) == before && !left);
    check("once a minute", !memory.look(rt, 60004, &left) && memory.look(rt, 60005, &left));
    JS_FreeRuntime(rt);
    return bad != 0;
}
