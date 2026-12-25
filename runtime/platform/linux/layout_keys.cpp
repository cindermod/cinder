// See layout_keys.h. libxkbcommon's public ABI, so the build needs no headers of it.
#include "platform/linux/layout_keys.h"
#include "core/log.h"
#include <cstring>
#include <dlfcn.h>
#include <sys/mman.h>

bool xkb_backspace_keys(const std::string& keymap, std::vector<std::vector<uint32_t>>& layouts) {
    constexpr uint32_t kBackSpace = 0xff08;   // XKB_KEY_BackSpace
    constexpr uint32_t kMaxKey = 767;
    layouts.clear();
    void* h = dlopen("libxkbcommon.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!h) return false;
    auto context_new = (void* (*)(int flags))dlsym(h, "xkb_context_new");
    auto context_unref = (void (*)(void*))dlsym(h, "xkb_context_unref");
    auto from_string = (void* (*)(void* context, const char* text, int format, int flags))dlsym(h, "xkb_keymap_new_from_string");
    auto keymap_unref = (void (*)(void*))dlsym(h, "xkb_keymap_unref");
    auto first = (uint32_t (*)(void*))dlsym(h, "xkb_keymap_min_keycode");
    auto last = (uint32_t (*)(void*))dlsym(h, "xkb_keymap_max_keycode");
    auto layout_count = (uint32_t (*)(void*))dlsym(h, "xkb_keymap_num_layouts");
    auto key_layouts = (uint32_t (*)(void*, uint32_t key))dlsym(h, "xkb_keymap_num_layouts_for_key");
    auto symbols = (int (*)(void*, uint32_t key, uint32_t layout, uint32_t level, const uint32_t** out))dlsym(h, "xkb_keymap_key_get_syms_by_level");
    if (!context_new || !context_unref || !from_string || !keymap_unref || !first || !last || !layout_count || !key_layouts || !symbols) return false;
    void* context = context_new(3);   // no include paths, no environment: the text has everything in it
    if (!context) return false;
    void* map = from_string(context, keymap.c_str(), 1, 0);   // XKB_KEYMAP_FORMAT_TEXT_V1
    if (map) {
        layouts.resize(layout_count(map));
        for (uint32_t key = first(map) < 8 ? 8 : first(map); key <= last(map) && key <= kMaxKey + 8; key++) {
            const uint32_t n = key_layouts(map, key);
            for (uint32_t l = 0; n && l < layouts.size(); l++) {
                const uint32_t* syms = nullptr;
                // (a key with fewer layouts goes round, as XKB's rule is)
                if (symbols(map, key, l % n, 0, &syms) == 1 && syms[0] == kBackSpace) layouts[l].push_back(key - 8);
            }
        }
        keymap_unref(map);
    }
    context_unref(context);
    return map && !layouts.empty();
}

void LayoutKeys::keymap(uint32_t format, int fd, uint32_t size) {
    std::string copy;
    if (format == 1 && fd >= 0 && size > 0 && size <= 4u << 20) {   // XKB_V1
        void* p = mmap(nullptr, size, PROT_READ, MAP_PRIVATE, fd, 0);
        if (p != MAP_FAILED) {
            copy.assign((const char*)p, strnlen((const char*)p, size));
            munmap(p, size);
        }
    }
    std::lock_guard<std::mutex> lk(mu);
    text = std::move(copy);
    layouts.clear();
}

void LayoutKeys::layout(uint32_t n) {
    std::lock_guard<std::mutex> lk(mu);
    group = n;
}

bool LayoutKeys::backspace(std::vector<uint32_t>& keys) {
    std::lock_guard<std::mutex> lk(mu);
    if (!text.empty()) {
        if (!xkb_backspace_keys(text, layouts)) vp_log("keys: the keyboard layout can't be read, Backspace is the usual key");
        text.clear();
        text.shrink_to_fit();
    }
    if (layouts.empty()) return false;
    keys = layouts[group % layouts.size()];
    return true;
}
