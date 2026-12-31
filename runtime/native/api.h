#pragma once
// Between Cinder and a user plugin with C++ (docs: website/docs/pages/native.md). Such a plugin is a library of its own that
// Cinder builds on the user's computer, maybe with another compiler than Cinder's: so only plain C goes across, texts through
// a function that takes them, and nothing throws. A plugin's native.cpp doesn't use this file: it includes the same headers
// as Cinder's own plugins ("core/plugins.h"), and native/glue.cpp, compiled into the library, makes them work over this table.
#include <stddef.h>
#include <stdint.h>

// What is here is part of what a built library depends on: any change raises the number, and every library is built again.
#define CINDER_NATIVE_API 2

extern "C" {
typedef void (*CinderPut)(void* to, const char* text, size_t size);   // takes a text; it is only valid during the call
typedef int (*CinderSmolStr)(const char* text, size_t size, CinderPut put, void* to);   // 1: put was called with another text

struct CinderNativeApi {
    uint32_t size, version;
    void (*log)(const char* line);
    uint8_t* (*symbol)(const char* name, int kind);   // 0 checked and logged, 1 checked, 2 unchecked
    void (*symbol_head)(const char* name, CinderPut put, void* to);
    uint8_t* (*exe)(int end);
    int (*hook)(const char* name, void* detour, void** orig);
    int (*enable_hook)(void* target, const char* name);
    void (*hook_unit)(int what);                      // 0 begin, 1 end, 2 fail
    void (*hook_when_out)(void* target, void (*fn)());
    int (*hook_not_in)(void* target);
    int (*minhook)(int what, void* target, void* detour, void** orig);   // 0 create, 1 enable, 2 disable, 3 remove
    void* (*prehook)(void* cb, uintptr_t ctx, void** trampoline);
    void* (*return_stub)(void* cb, void* ret, void** trampoline);
    int64_t (*field)(const char* name, int64_t other, int optional);
    const char* (*build)(int release);
    int (*is_baseline)();
    int (*offsets_checked)(const char* what);
    int (*plugin_enabled)(const char* plugin, int def);
    void (*setting)(const char* plugin, const char* key, int raw, CinderPut put, void* to);   // as JSON; key null: all of the plugin's
    int (*setting_set)(const char* plugin, const char* key, const char* json);
    unsigned (*settings_generation)();
    void (*feature)(int what, int value);             // 0 cinder_feature_says, 1 cinder_feature_none
    int (*smolstr_filter)(CinderSmolStr filter);
    int (*smolstr_make)(void* out, const char* text, size_t size);   // out null: whether it can
    void (*smolstr_drop)(void* s);
    void* (*alloc)(size_t size, size_t align);        // memory that Phoenix frees
    void (*redraw)();
    int (*clock_hours)();
    int (*reply_name)(uint64_t answered, uint64_t author, uint64_t reply, const char* name, size_t size, CinderPut put, void* to);   // 0: JS is busy
    void* (*system)(const char* name);                // Linux: the functions behind platform/linux/include/windows.h
};

struct CinderNativeParts {   // what the library has in it, told to Cinder one by one
    void* to;
    void (*patch)(void* to, int i, const char* plugin, int portable, const char* feature);
    void (*helper)(void* to, int i, const char* plugin, const char* name, int portable);
};

#ifdef _WIN32
#define CINDER_NATIVE_EXPORT __declspec(dllexport)
#else
#define CINDER_NATIVE_EXPORT __attribute__((visibility("default")))
#endif
typedef int (*CinderNativeLoad)(const CinderNativeApi* api, const CinderNativeParts* parts);   // "cinder_plugin_load": the API's number, 0: it can't be used
typedef int (*CinderNativePatch)(int i);                                                       // "cinder_plugin_patch": 0: it threw
typedef int (*CinderNativeHelper)(int i, const char* args, CinderPut put, void* to);           // "cinder_plugin_helper": 0: it threw, and put has why
}
