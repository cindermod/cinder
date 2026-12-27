// Which channel is open, as Phoenix itself records it (SelectedChannelStore, js/cinder/stores.js). The chat pane says it
// too (ui/ui_inject.cpp), but a forum, a locked channel and Friends have no chat pane: there the channel before stayed
// the selected one.
//
// Phoenix keeps where you are in its database, in a key-value store, and writes "selected_channel" there each time you
// open something: kv_store_set(store, key, key length, value, value length) -> bool changed, the value null for none
// (scanner/src/finders/navigation.rs). The store writes little else, and each write goes to the disk: the look at the
// key is nothing next to it.
#include <atomic>
#include <cstdint>
#include <string_view>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/open_channel.h"
#include "core/symbols.h"

// How often something was opened, Settings too (core/settings_entry.cpp). betterUploadButton/native.cpp: a chat drawn
// before the last time may be gone, or covered.
extern "C" { __attribute__((visibility("hidden"))) std::atomic<uint32_t> cinder_places_opened{0}; }

namespace {

using KvSet = bool (*)(void* store, const char* key, size_t key_len, const char* value, size_t value_len);
KvSet g_set = nullptr;

constexpr uint64_t kUnknown = UINT64_MAX;                 // nothing written yet
std::atomic<uint64_t> g_open{kUnknown};
std::atomic<void (*)(uint64_t)> g_listener{nullptr};

bool hook_kv_set(void* store, const char* key, size_t key_len, const char* value, size_t value_len) {
    if (open_channel_key(key, key_len)) {
        const uint64_t id = value ? open_channel_id({value, value_len}) : 0;
        cinder_places_opened.fetch_add(1, std::memory_order_relaxed);
        g_open.store(id);
        if (auto fn = g_listener.load()) fn(id);
    }
    return g_set(store, key, key_len, value, value_len);
}

}  // namespace

void open_channel_install() {
    if (!cinder_symbol_opt("kv_store_set")) {
        vp_log("open channel: kv_store_set not found on this build, a forum doesn't count as the open channel");
        return;
    }
    if (!cinder_hook("kv_store_set", (void*)&hook_kv_set, (void**)&g_set))
        vp_log("open channel: hook failed, a forum doesn't count as the open channel");
}

// fn(id) for each channel opened, 0 for none, the same one again too (after a switch of accounts the stores know none);
// on the thread that records it. The one open already comes at once.
void open_channel_listen(void (*fn)(uint64_t)) {
    g_listener.store(fn);
    // as ui_inject_set_channel_listener: a change racing this must not be followed by the older value
    for (uint64_t sent = kUnknown, id; fn && (id = g_open.load()) != sent; sent = id) fn(id);
}
