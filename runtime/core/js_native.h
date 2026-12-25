#pragma once
// A C++ function for JavaScript. It is called through js_native_call, because no exception may leave it: QuickJS is C and
// knows none, so one ends Discord. JavaScript gets an error to catch instead.
#include <algorithm>
#include <exception>
#include <vector>
#include "core/log_clean.h"
extern "C" {
#include "quickjs.h"
}

// The functions, by the number that QuickJS passes on. One context, so only ever used under its lock.
inline std::vector<JSCFunction*>& js_natives() {
    static std::vector<JSCFunction*> list;
    return list;
}

inline JSValue js_native_call(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv, int which) {
    try {
        return js_natives()[(size_t)which](ctx, self, argc, argv);
    } catch (const std::exception& e) {
        // Not JS_ThrowInternalError: this QuickJS lets no JavaScript catch those.
        return JS_ThrowPlainError(ctx, "Cinder couldn't do that (%s)", cinder_error_kind(e).c_str());
    }
}

inline JSValue js_native(JSContext* ctx, JSCFunction* fn, const char* name, int args) {
    auto& list = js_natives();
    size_t at = (size_t)(std::find(list.begin(), list.end(), fn) - list.begin());
    if (at == list.size()) list.push_back(fn);
    return JS_NewCFunctionMagic(ctx, js_native_call, name, args, JS_CFUNC_generic_magic, (int)at);
}
