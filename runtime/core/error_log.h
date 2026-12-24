#pragma once
// What the log may say about an error that nobody caught. People share the log, and an error's text can have anything in
// it: what a plugin wrote, or the name of whatever it asked for. js/cinder.js' errorText says what is harmless: the kind,
// a reason from a fixed list, and places in numbered files (core/user_modules.h).
// It is kept from the moment cinder.js has run, so it doesn't depend on globalThis.__cinder. Before that, and when it has no
// answer, the log gets what core/log_clean.h says of an error: its kind, and the places in Cinder's own files.
// Needs only QuickJS and core/log_clean.h: test/error_log_test.cpp runs it.
#include "core/log_clean.h"
#include <string>
extern "C" {
#include "quickjs.h"
}

class ErrorLog {
public:
    explicit ErrorLog(bool (*ours)(const std::string& file)) : ours_(ours) {}

    // Right after cinder.js has run, before any plugin.
    void core_ran(JSContext* ctx) {
        JSValue global = JS_GetGlobalObject(ctx), cinder = JS_GetPropertyStr(ctx, global, "__cinder");
        words_ = JS_IsObject(cinder) ? JS_GetPropertyStr(ctx, cinder, "errorText") : JS_UNDEFINED;
        JS_FreeValue(ctx, cinder); JS_FreeValue(ctx, global);
    }

    // loading: a file was being read, so a SyntaxError is about the code. Reading an error can run a plugin's code.
    std::string line(JSContext* ctx, JSValueConst e, bool loading) const {
        std::string out;
        if (JS_IsFunction(ctx, words_)) {
            JSValue args[] = {JS_DupValue(ctx, e), JS_NewBool(ctx, loading)};
            JSValue r = JS_Call(ctx, words_, JS_UNDEFINED, 2, args);
            if (JS_IsException(r)) JS_FreeValue(ctx, JS_GetException(ctx));
            else out = text(ctx, r);
            JS_FreeValue(ctx, r); JS_FreeValue(ctx, args[0]);
        }
        return out.empty() ? cinder_js_error(field(ctx, e, "name"), field(ctx, e, "stack"), ours_) : out;
    }

    // Everything the error says, for core/dev_log.h only: never for cindercore.log.
    static std::string full(JSContext* ctx, JSValueConst e) {
        if (!JS_IsObject(e)) return text(ctx, e);
        const std::string name = field(ctx, e, "name"), stack = field(ctx, e, "stack");
        return (name.empty() ? "Error" : name) + ": " + field(ctx, e, "message") + (stack.empty() ? "" : "\n" + stack.substr(0, stack.find_last_not_of('\n') + 1));
    }

private:
    static std::string text(JSContext* ctx, JSValueConst v) {
        std::string out;
        if (const char* s = JS_ToCString(ctx, v)) { out = s; JS_FreeCString(ctx, s); }
        else JS_FreeValue(ctx, JS_GetException(ctx));
        return out;
    }
    static std::string field(JSContext* ctx, JSValueConst e, const char* key) {
        JSValue v = JS_IsObject(e) ? JS_GetPropertyStr(ctx, e, key) : JS_UNDEFINED;
        if (JS_IsException(v)) JS_FreeValue(ctx, JS_GetException(ctx));   // a getter that throws
        std::string out = JS_IsString(v) ? text(ctx, v) : std::string();
        JS_FreeValue(ctx, v);
        return out;
    }

    bool (*ours_)(const std::string& file);
    JSValue words_ = JS_UNDEFINED;   // held for as long as the context is there
};
