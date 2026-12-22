#pragma once
// What the log may say about an error that nobody caught. People share the log, and an error's text can have anything in
// it: what a plugin wrote, or the name of whatever it asked for. js/cinder.js' errorText says what is harmless: the kind,
// a reason from a fixed list, and places in numbered files (core/user_modules.h).
// It is kept from the moment cinder.js has run: a plugin can remove or replace globalThis.__cinder, but not this.
// Needs only QuickJS: test/error_log_test.cpp runs it.
#include <string>
extern "C" {
#include "quickjs.h"
}

class ErrorLog {
public:
    // Right after cinder.js has run, before any plugin.
    void core_ran(JSContext* ctx) {
        JSValue global = JS_GetGlobalObject(ctx), cinder = JS_GetPropertyStr(ctx, global, "__cinder");
        words_ = JS_IsObject(cinder) ? JS_GetPropertyStr(ctx, cinder, "errorText") : JS_UNDEFINED;
        core_ran_ = true;
        JS_FreeValue(ctx, cinder); JS_FreeValue(ctx, global);
    }

    // loading: a file was being read, so a SyntaxError is about the code. Reading an error can run a plugin's code.
    std::string line(JSContext* ctx, JSValueConst e, bool loading) const {
        if (!core_ran_) return raw(ctx, e);   // no plugin has run yet: all of this is our own
        std::string out;
        if (JS_IsFunction(ctx, words_)) {
            JSValue args[] = {JS_DupValue(ctx, e), JS_NewBool(ctx, loading)};
            JSValue r = JS_Call(ctx, words_, JS_UNDEFINED, 2, args);
            if (JS_IsException(r)) JS_FreeValue(ctx, JS_GetException(ctx));
            else out = text(ctx, r);
            JS_FreeValue(ctx, r); JS_FreeValue(ctx, args[0]);
        }
        return out.empty() ? "an error that can't be read" : out;
    }

private:
    static std::string text(JSContext* ctx, JSValueConst v) {
        std::string out;
        if (const char* s = JS_ToCString(ctx, v)) { out = s; JS_FreeCString(ctx, s); }
        else JS_FreeValue(ctx, JS_GetException(ctx));
        return out;
    }
    static std::string raw(JSContext* ctx, JSValueConst e) {
        std::string out = text(ctx, e);
        if (!JS_IsObject(e)) return out;
        JSValue stack = JS_GetPropertyStr(ctx, e, "stack");
        out += " " + text(ctx, stack);
        JS_FreeValue(ctx, stack);
        return out;
    }

    bool core_ran_ = false;
    JSValue words_ = JS_UNDEFINED;   // held for as long as the context is there
};
