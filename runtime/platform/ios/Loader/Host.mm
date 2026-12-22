// The bridge between Discord's React Native engine (Hermes, through JSI) and Cinder's (CinderHost).
//
// React Native tells its host about each new engine, on the JavaScript thread, before it loads the
// app's bundle: -[RCTHost instance:didInitializeRuntime:]. We run runtime/host/react-native there. Only
// text goes between the two engines. What Cinder sends is run on the JavaScript thread through React
// Native's own way in, -[RCTInstance callFunctionOnBufferedRuntimeExecutor:], which waits until the bundle
// has loaded. After -[RCTInstance invalidate] (Discord reloads itself) that call would crash, so we hook that too.
// JSI is a C++ interface, so jsi.h has to be the one the app was built with (see prepare.sh).
#import "Host.h"
#import <CinderRuntime/CinderRuntime-Swift.h>
#import <objc/runtime.h>
#include <functional>
#include <memory>
#include <mutex>
#include <jsi/jsi.h>
#include "HostScript.h"

namespace jsi = facebook::jsi;

namespace {
NSArray<NSString *> *g_without;
dispatch_block_t g_open;
BOOL (^g_starts)(void);
void (^g_status)(NSString *);
void (^g_count)(NSString *);
void (*g_original)(id, SEL, id, jsi::Runtime *);
void (*g_invalidate)(id, SEL);
SEL g_schedule;

struct Script : jsi::Buffer {
    size_t size() const override { return sizeof kHostScript; }
    const uint8_t *data() const override { return kHostScript; }
};

NSString *string(jsi::Runtime &rt, const jsi::Value *args, size_t count, size_t i) {
    if (i >= count || !args[i].isString()) return @"";
    std::string s = args[i].getString(rt).utf8(rt);
    return [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding] ?: @"";
}

// Only the part's name is saved and reaches the system's log. The text can hold what Discord gave us.
void failed(NSString *part, NSString *text) {
    g_status([@"failed: " stringByAppendingString:part]);
    [CinderHost.shared failed:part text:text];
}

template <class F> void method(jsi::Runtime &rt, jsi::Object &object, const char *name, unsigned count, F &&body) {
    object.setProperty(rt, name, jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, name), count,
        [body](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t n) -> jsi::Value {
            @autoreleasepool { return body(rt, args, n); }
        }));
}

NSInteger number(const jsi::Value *args, size_t count, size_t i) { return i < count && args[i].isNumber() ? (NSInteger)args[i].getNumber() : 0; }

// The engine that runs now. Only g_engine keeps it, so for everything that is still on its way to an engine
// that is over, weak.lock() fails. Its fields are for its own JavaScript thread.
struct Engine {
    const void *instance;
    NSInteger session = 0;
    jsi::Function *receive = nullptr;   // never deleted: that isn't allowed any more once its runtime is gone
};
std::mutex g_lock;                  // for g_engine, and held while something is handed to its instance
std::shared_ptr<Engine> g_engine;

void install(jsi::Runtime &rt, id instance) {
    auto engine = std::make_shared<Engine>();
    engine->instance = (__bridge const void *)instance;
    std::weak_ptr<Engine> weak = engine;
    {
        std::lock_guard<std::mutex> guard(g_lock);
        g_engine = std::move(engine);
    }
    __weak id host = instance;
    jsi::Object bridge(rt);
    jsi::Array without(rt, g_without.count);
    for (NSUInteger i = 0; i < g_without.count; i++) without.setValueAtIndex(rt, i, jsi::String::createFromUtf8(rt, g_without[i].UTF8String));
    bridge.setProperty(rt, "without", without);
    method(rt, bridge, "connect", 1, [weak, host](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        NSArray *features = [NSJSONSerialization JSONObjectWithData:[string(rt, args, n, 0) dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        NSInteger session = [CinderHost.shared connect:@"react-native" features:features ?: @[] receive:^(NSString *feature, NSString *name, NSString *text) {
            // This runs inside the plugin's call. What it asked for is done later, on Discord's thread.
            uint32_t plugin = CinderHost.shared.pluginNow;
            std::function<void(jsi::Runtime &)> work = [weak, plugin, feature, name, text](jsi::Runtime &rt) {
                auto engine = weak.lock();
                if (!engine || !engine->receive) return;
                [CinderHost.shared note:plugin feature:feature phoenix:NO];
                try {
                    engine->receive->call(rt, jsi::String::createFromUtf8(rt, feature.UTF8String), jsi::String::createFromUtf8(rt, name.UTF8String),
                                          jsi::String::createFromUtf8(rt, text.UTF8String));
                } catch (const std::exception &) { g_count(@"receive-failed"); }
                [CinderHost.shared note:0 feature:@"" phoenix:NO];
            };
            std::lock_guard<std::mutex> guard(g_lock);
            id instance = host;
            if (!instance || weak.expired()) return;
            ((void (*)(id, SEL, std::function<void(jsi::Runtime &)> &&))[instance methodForSelector:g_schedule])(instance, g_schedule, std::move(work));
        }];
        if (auto engine = weak.lock()) engine->session = session;
        return jsi::Value((double)session);
    });
    method(rt, bridge, "state", 3, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        NSString *feature = string(rt, args, n, 1), *state = string(rt, args, n, 2);
        [CinderHost.shared state:number(args, n, 0) feature:feature is:state];
        g_status([NSString stringWithFormat:@"%@=%@", feature, state]);
        return jsi::Value::undefined();
    });
    method(rt, bridge, "from", 4, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        NSString *out = [CinderHost.shared ask:number(args, n, 0) feature:string(rt, args, n, 1) name:string(rt, args, n, 2) args:string(rt, args, n, 3)];
        const char *utf8 = out.UTF8String;
        return utf8 ? jsi::Value(jsi::String::createFromUtf8(rt, utf8)) : jsi::Value::undefined();
    });
    method(rt, bridge, "post", 4, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        NSString *feature = string(rt, args, n, 1);
        // Opening the settings must work even when the runtime doesn't.
        if ([feature isEqualToString:@"settings.open"]) dispatch_async(dispatch_get_main_queue(), g_open);
        else [CinderHost.shared tell:number(args, n, 0) feature:feature name:string(rt, args, n, 2) args:string(rt, args, n, 3)];
        return jsi::Value::undefined();
    });
    method(rt, bridge, "receive", 1, [weak](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        if (auto engine = weak.lock(); engine && n && args[0].isObject() && args[0].getObject(rt).isFunction(rt))
            engine->receive = new jsi::Function(args[0].getObject(rt).getFunction(rt));
        return jsi::Value::undefined();
    });
    method(rt, bridge, "note", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        [CinderHost.shared note:0 feature:string(rt, args, n, 0) phoenix:NO];
        return jsi::Value::undefined();
    });
    // Read when a message or a request got no answer, so without the runtime.
    method(rt, bridge, "isOn", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        return jsi::Value((bool)[CinderHost.shared isOn:string(rt, args, n, 0)]);
    });
    method(rt, bridge, "isOff", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        return jsi::Value((bool)[CinderHost.shared isOff:string(rt, args, n, 0)]);
    });
    method(rt, bridge, "decide", 2, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        if (n > 1 && args[1].isBool()) [CinderHost.shared decide:string(rt, args, n, 0) again:args[1].getBool()];
        return jsi::Value::undefined();
    });
    method(rt, bridge, "report", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        NSString *word = string(rt, args, n, 0);
        if ([word isEqualToString:@"running"]) g_status(word); else g_count(word);
        return jsi::Value::undefined();
    });
    method(rt, bridge, "failed", 1, [](jsi::Runtime &rt, const jsi::Value *args, size_t n) -> jsi::Value {
        failed(string(rt, args, n, 0), string(rt, args, n, 1));
        return jsi::Value::undefined();
    });
    rt.global().setProperty(rt, "__cinderHost", bridge);
    rt.evaluateJavaScript(std::make_shared<Script>(), "cinder.js");
}

void didInitializeRuntime(id self, SEL cmd, id instance, jsi::Runtime *rt) {
    g_original(self, cmd, instance, rt);
    if (!g_starts()) return;
    g_status(@"started");
    try {
        install(*rt, instance);
    } catch (const std::exception &e) {
        failed(@"start", @(e.what()) ?: @"");
    }
}

void invalidate(id self, SEL cmd) {
    {
        std::lock_guard<std::mutex> guard(g_lock);
        if (g_engine && g_engine->instance == (__bridge const void *)self) g_engine.reset();
    }
    g_invalidate(self, cmd);
}
}  // namespace

BOOL CinderHookReactNative(NSArray<NSString *> *without, dispatch_block_t openSettings, BOOL (^starts)(void),
                           void (^status)(NSString *), void (^count)(NSString *)) {
    SEL selector = NSSelectorFromString(@"instance:didInitializeRuntime:");
    Method m = class_getInstanceMethod(NSClassFromString(@"RCTHost"), selector);
    // (id instance, jsi::Runtime &): leave a build with another signature alone.
    if (!m || method_getNumberOfArguments(m) != 4) return NO;
    char type[8] = {};
    method_getArgumentType(m, 3, type, sizeof type);
    if (type[0] != '^') return NO;
    g_schedule = NSSelectorFromString(@"callFunctionOnBufferedRuntimeExecutor:");
    Class instance = NSClassFromString(@"RCTInstance");
    Method schedule = class_getInstanceMethod(instance, g_schedule), end = class_getInstanceMethod(instance, NSSelectorFromString(@"invalidate"));
    if (!schedule || method_getNumberOfArguments(schedule) != 3 || !end || method_getNumberOfArguments(end) != 2) return NO;
    g_without = [without copy];
    g_open = [openSettings copy];
    g_starts = [starts copy];
    g_status = [status copy];
    g_count = [count copy];
    g_invalidate = (decltype(g_invalidate))method_setImplementation(end, (IMP)invalidate);
    g_original = (decltype(g_original))method_setImplementation(m, (IMP)didInitializeRuntime);
    return YES;
}
