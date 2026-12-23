// Build tool (Linux, build.sh): compiles the embedded JavaScript (out/gen/js_bundle.cpp) to QuickJS bytecode, so
// Cinder reads it at start instead of parsing 1.3 MB of source. Linked with the QuickJS objects and the bundle
// of the build it is for.
//   js_bytecode OUT.cpp      writes what core/js_bundle.h declares under CINDER_JS_BYTECODE
//
// QuickJS's bytecode only fits the engine that made it, and isn't checked when it is read. So OUT says which
// sources it came from (js_code_key: the engine's and the bundle's), and core/js.cpp reads the source instead
// when it isn't built from the same.
//
// The functions' source text is left out (half of the size, and memory the plugins would keep), except where a
// plugin is defined and a function is empty: js/cinder.js asks String(p.start) whether a plugin's start is.
// Line numbers stay.
#include "core/js_bundle.h"
#include "out/gen/qjs_commit.h"
#include <cstdio>
#include <cstring>
#include <regex>
#include <string>
extern "C" {
#include "quickjs.h"
}

namespace {
// Whatever a file imports: an empty module. Only the names go into the bytecode.
JSModuleDef* stub(JSContext* ctx, const char* name, void*) {
    return JS_NewCModule(ctx, name, [](JSContext*, JSModuleDef*) { return 0; });
}

bool needs_source(const EmbeddedJs& e) {
    static const std::regex empty(R"(\)\s*\{\s*\})");   // (as startsItself in js/cinder.js looks for it)
    return strstr(e.data, "definePlugin") && std::regex_search(e.data, empty);
}

bool compile(JSRuntime* rt, const EmbeddedJs& e, std::string& out) {
    JSContext* ctx = JS_NewContext(rt);
    const bool script = !strcmp(e.path, "js/cinder.js");   // (defines no plugin of its own)
    JSValue v = JS_Eval(ctx, e.data, e.size, e.path, (script ? JS_EVAL_TYPE_GLOBAL : JS_EVAL_TYPE_MODULE) | JS_EVAL_FLAG_COMPILE_ONLY);
    size_t n = 0;
    uint8_t* code = nullptr;
    if (!JS_IsException(v))
        code = JS_WriteObject(ctx, &n, v, JS_WRITE_OBJ_BYTECODE | (!script && needs_source(e) ? 0 : JS_WRITE_OBJ_STRIP_SOURCE));
    if (code) out.assign((const char*)code, n);
    else {
        JSValue err = JS_GetException(ctx);
        const char* s = JS_ToCString(ctx, err);
        fprintf(stderr, "%s: %s\n", e.path, s ? s : "?");
        JS_FreeCString(ctx, s);
        JS_FreeValue(ctx, err);
    }
    js_free(ctx, code);
    JS_FreeValue(ctx, v);
    JS_FreeContext(ctx);
    return code != nullptr;
}
}  // namespace

int main(int argc, char** argv) {
    if (argc != 2) { fprintf(stderr, "js_bytecode OUT.cpp\n"); return 2; }
    JSRuntime* rt = JS_NewRuntime();
    JS_SetMaxStackSize(rt, 0);
    JS_SetModuleLoaderFunc(rt, nullptr, stub, nullptr);
    std::string text = "// Written by tools/js_bytecode.cpp.\n#include <cstddef>\n#include \"core/js_bundle.h\"\n", table;
    size_t files = 0, bytes = 0;
    for (const EmbeddedJs* e = cinder_js_files; e->path; e++, files++) {
        std::string code;
        if (!compile(rt, *e, code)) return 1;
        bytes += code.size();
        const std::string name = "b" + std::to_string(files);
        text += "static const unsigned char " + name + "[] = {";
        for (unsigned char c : code) text += std::to_string(c) + ",";
        text += "};\n";
        table += std::string("    {\"") + e->path + "\", " + name + ", sizeof " + name + "},\n";
    }
    JS_FreeRuntime(rt);
    text += "const JsBytecode cinder_js_bytecode[] = {\n" + table + "    {nullptr, nullptr, 0},\n};\n" +
            "const char cinder_js_bytecode_key[] = \"" + js_code_key(CINDER_QJS_SOURCES) + "\";\n";
    const std::string tmp = std::string(argv[1]) + ".tmp";
    FILE* f = fopen(tmp.c_str(), "wb");
    if (!f) { perror(tmp.c_str()); return 1; }
    const bool ok = fwrite(text.data(), 1, text.size(), f) == text.size();
    if (fclose(f) || !ok || rename(tmp.c_str(), argv[1])) { perror(argv[1]); return 1; }
    printf("compiled %zu js files to %zu KB of bytecode\n", files, bytes / 1024);
}
