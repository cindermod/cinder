// The bridge between Discord's React Native engine (Hermes, through JSI) and Cinder.
//
// React Native tells its host about each new engine, on the JavaScript thread, before it loads the
// app's bundle: -[RCTHost instance:didInitializeRuntime:]. We run host.js there. JSI is a C++
// interface, so jsi.h has to be the one the app was built with (see prepare.sh and the README).
#import "Host.h"
#import <objc/runtime.h>
#include <jsi/jsi.h>
#include "HostScript.h"

namespace jsi = facebook::jsi;

namespace {
CinderTransform g_transform;
dispatch_block_t g_open;
BOOL (^g_starts)(void);
void (^g_status)(NSString *);
void (^g_count)(NSString *);
void (*g_original)(id, SEL, id, jsi::Runtime *);

struct Script : jsi::Buffer {
    size_t size() const override { return sizeof kHostScript; }
    const uint8_t *data() const override { return kHostScript; }
};

NSString *string(jsi::Runtime &rt, const jsi::Value *args, size_t count, size_t i) {
    if (i >= count || !args[i].isString()) return @"";
    std::string s = args[i].getString(rt).utf8(rt);
    return [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding] ?: @"";
}

template <class F> void method(jsi::Runtime &rt, jsi::Object &object, const char *name, unsigned count, F &&body) {
    object.setProperty(rt, name, jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, name), count,
        [body](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t n) -> jsi::Value {
            @autoreleasepool { return body(rt, args, n); }
        }));
}

void install(jsi::Runtime &rt) {
    jsi::Object host(rt);
    if (g_transform) method(rt, host, "transform", 2, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        NSString *out = g_transform(string(rt, args, n, 0), string(rt, args, n, 1));
        const char *utf8 = out.UTF8String;
        return utf8 ? jsi::Value(jsi::String::createFromUtf8(rt, utf8)) : jsi::Value::null();
    });
    method(rt, host, "openSettings", 0, [](jsi::Runtime &, const jsi::Value *, size_t) -> jsi::Value {
        dispatch_async(dispatch_get_main_queue(), g_open);
        return jsi::Value::undefined();
    });
    method(rt, host, "ready", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        g_status(string(rt, args, n, 0));
        return jsi::Value::undefined();
    });
    method(rt, host, "count", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        g_count(string(rt, args, n, 0));
        return jsi::Value::undefined();
    });
    method(rt, host, "failed", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        g_status([@"failed: " stringByAppendingString:string(rt, args, n, 0)]);
        return jsi::Value::undefined();
    });
    rt.global().setProperty(rt, "__cinderHost", host);
    rt.evaluateJavaScript(std::make_shared<Script>(), "cinder.js");
}

void didInitializeRuntime(id self, SEL cmd, id instance, jsi::Runtime *rt) {
    g_original(self, cmd, instance, rt);
    if (!g_starts()) return;
    g_status(@"started");
    try {
        install(*rt);
    } catch (const std::exception &e) {
        g_status([NSString stringWithFormat:@"failed: %.200s", e.what()]);
    }
}
}  // namespace

BOOL CinderHookReactNative(CinderTransform transform, dispatch_block_t openSettings, BOOL (^starts)(void),
                           void (^status)(NSString *), void (^count)(NSString *)) {
    SEL selector = NSSelectorFromString(@"instance:didInitializeRuntime:");
    Method m = class_getInstanceMethod(NSClassFromString(@"RCTHost"), selector);
    // (id instance, jsi::Runtime &): leave a build with another signature alone.
    if (!m || method_getNumberOfArguments(m) != 4) return NO;
    char type[8] = {};
    method_getArgumentType(m, 3, type, sizeof type);
    if (type[0] != '^') return NO;
    g_transform = [transform copy];
    g_open = [openSettings copy];
    g_starts = [starts copy];
    g_status = [status copy];
    g_count = [count copy];
    g_original = (decltype(g_original))method_setImplementation(m, (IMP)didInitializeRuntime);
    return YES;
}
