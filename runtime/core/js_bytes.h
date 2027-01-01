#pragma once
// The bytes a JavaScript value holds, and their text.
#include <cstdint>
#include <string>
extern "C" {
#include "quickjs.h"
}

// Calls use(bytes, size) with what an ArrayBuffer or a typed array (a Uint8Array...) holds, and returns whether v is
// one (a DataView isn't, for QuickJS). The bytes are only there during the call.
template <class Use> bool js_with_bytes(JSContext* ctx, JSValueConst v, Use&& use) {
    size_t n = 0;
    if (uint8_t* p = JS_GetArrayBuffer(ctx, &n, v)) {
        use((const char*)p, n);
        return true;
    }
    JS_FreeValue(ctx, JS_GetException(ctx));   // not an ArrayBuffer: clear the TypeError
    size_t off = 0, len = 0, per = 0;
    JSValue buf = JS_GetTypedArrayBuffer(ctx, v, &off, &len, &per);
    if (JS_IsException(buf)) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return false;
    }
    uint8_t* p = JS_GetArrayBuffer(ctx, &n, buf);
    if (p && off + len <= n) use((const char*)p + off, len);
    else use("", 0);
    JS_FreeValue(ctx, buf);
    return true;
}

// __native.utf8Text(bytes): their text (UTF-8), or undefined when it isn't bytes. js/cinder.js TextDecoder decodes with it:
// in JavaScript a large answer (250 KB) takes longer than a plugin may hold up a request.
inline JSValue n_utf8_text(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    JSValue text = JS_UNDEFINED;
    if (argc > 0) js_with_bytes(ctx, argv[0], [&](const char* p, size_t n) { text = JS_NewStringLen(ctx, p, n); });
    return text;
}
