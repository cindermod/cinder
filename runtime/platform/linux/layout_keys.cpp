// See layout_keys.h. libxkbcommon's public ABI, so the build needs no headers of it.
#include "platform/linux/layout_keys.h"
#include "core/log.h"
#include <cstring>
#include <dlfcn.h>
#include <sys/mman.h>

bool xkb_layouts(const std::string& keymap, std::vector<KeyboardLayout>& layouts) {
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
    auto unicode = (uint32_t (*)(uint32_t keysym))dlsym(h, "xkb_keysym_to_utf32");
    if (!unicode || !context_new || !context_unref || !from_string || !keymap_unref || !first || !last || !layout_count || !key_layouts || !symbols) return false;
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
                if (symbols(map, key, l % n, 0, &syms) == 1 && syms[0] == kBackSpace) layouts[l].backspace.push_back(key - 8);
                if (key < 10 || key > 19) continue;   // KEY_1 is evdev's 2, KEY_0 its 11
                for (uint32_t level = 0; level < 2; level++)
                    if (symbols(map, key, l % n, level, &syms) == 1) layouts[l].row[key - 10][level] = unicode(syms[0]);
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

const KeyboardLayout* LayoutKeys::now() {
    if (!text.empty()) {
        if (!xkb_layouts(text, layouts)) vp_log("keys: the keyboard layout can't be read, Backspace is the usual key");
        text.clear();
        text.shrink_to_fit();
    }
    return layouts.empty() ? nullptr : &layouts[group % layouts.size()];
}

bool LayoutKeys::backspace(std::vector<uint32_t>& keys) {
    std::lock_guard<std::mutex> lk(mu);
    const KeyboardLayout* l = now();
    if (l) keys = l->backspace;
    return l;
}

int LayoutKeys::number_row(uint32_t cp, bool* shift) {
    std::lock_guard<std::mutex> lk(mu);
    const KeyboardLayout* l = cp ? now() : nullptr;
    for (int i = 0; l && i < 10; i++)
        for (int level = 0; level < 2; level++)
            if (l->row[i][level] == cp) { *shift = level == 1; return i == 9 ? '0' : '1' + i; }
    return 0;
}
