// core/js_bytes.h in the QuickJS that Cinder embeds, with the TextDecoder of js/cinder.js on top: the text is right, and a
// large answer is there well within the time a plugin may hold up a request (GifProviderSwitcher's search: 250 KB).
// Run by js_bytes_test.sh, which gives the decoder's source.
#include "core/js_bytes.h"
#include <chrono>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>

static int bad = 0;
static void check(const char* what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what); bad += !pass; }

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    std::stringstream source;
    source << std::ifstream(argv[1], std::ios::binary).rdbuf();
    JSRuntime* rt = JS_NewRuntime();
    JSContext* ctx = JS_NewContext(rt);
    JSValue global = JS_GetGlobalObject(ctx), native = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, native, "utf8Text", JS_NewCFunction(ctx, n_utf8_text, "utf8Text", 1));
    JS_SetPropertyStr(ctx, global, "N", native);
    auto run = [&](const std::string& code) {
        JSValue v = JS_Eval(ctx, code.data(), code.size(), "test.js", JS_EVAL_TYPE_GLOBAL);
        if (JS_IsException(v)) {
            JSValue e = JS_GetException(ctx);
            const char* text = JS_ToCString(ctx, e);
            printf("     %s\n", text ? text : "?");
            JS_FreeCString(ctx, text);
            JS_FreeValue(ctx, e);
        }
        const bool yes = JS_ToBool(ctx, v) == 1;
        JS_FreeValue(ctx, v);
        return yes;
    };
    run(source.str() + "\n;globalThis.D = new TextDecoder(); globalThis.native = N; globalThis.js = b => { N = {}; try { return D.decode(b); } finally { N = native; } }; 1");
    run("globalThis.bytes = new Uint8Array([72, 105, 32, 0xc3, 0xa4, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x8e, 0x89, 0, 33]); 1");
    const std::string want = "'Hi \\u00e4\\u20ac\\u{1f389}\\0!'";
    check("bytes as text, a NUL and an emoji in it", run("D.decode(bytes) === " + want));
    check("an ArrayBuffer", run("D.decode(bytes.buffer) === " + want));
    check("a part of a larger buffer", run("D.decode(bytes.subarray(3, 8)) === '\\u00e4\\u20ac'"));
    check("nothing in it", run("D.decode(new Uint8Array(0)) === '' && D.decode() === '' && D.decode(new ArrayBuffer(0)) === ''"));
    check("broken bytes don't stop it", run("D.decode(new Uint8Array([65, 0xff, 66])) === 'A\\ufffdB'"));
    check("not bytes: no answer", run("N.utf8Text('text') === undefined && N.utf8Text() === undefined && N.utf8Text({}) === undefined"));
    check("the same as without the core's help", run("js(bytes) === D.decode(bytes)"));

    std::string large = "{\"results\":[";
    while (large.size() < 250 * 1024) large += "{\"id\":\"1\",\"title\":\"caf\xc3\xa9\",\"url\":\"https://media.tenor.com/1/a.mp4\"},";
    large += "0]}";
    JS_SetPropertyStr(ctx, global, "large", JS_NewArrayBufferCopy(ctx, (const uint8_t*)large.data(), large.size()));
    auto best = [&](const char* code) {
        double least = 1e9;
        for (int i = 0; i < 3; i++) {
            const auto t = std::chrono::steady_clock::now();
            if (!run(code)) return -1.0;
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
            if (ms < least) least = ms;
        }
        return least;
    };
    const double with = best("globalThis.text = D.decode(large); JSON.parse(text).results.length > 1000"), without = best("js(large) === text");
    printf("     250 KB: %.1f ms, in JavaScript alone %.1f ms\n", with, without);
    check("a large answer is right", with >= 0 && without >= 0);
    check("a large answer is at least four times as fast", with >= 0 && with * 4 < without);
    JS_FreeValue(ctx, global);
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    return bad != 0;
}
