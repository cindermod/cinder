#pragma once
// What Cinder writes into Discord's Avatar and DisplayName before Discord draws them (ui/user_look.cpp), apart from
// the calls themselves, so that test/user_look_layout_test.cpp can check it without Discord.
//
// Each layout belongs to one size of the struct. patcher/look_elements.py puts a size into the map only after it
// compared the constructor, the setters and the render with these offsets; any other size has no layout here. A second
// layout of the same size has a 1 above it (0x10118).
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>

namespace look {

constexpr size_t kMost = 0x200;   // of either struct: the buffers in user_look.cpp

// gpui's ImageSource. Discord's picture helper always answers kind 4: an Arc (its strong count first) and a vtable.
struct Source { int64_t kind; int64_t* arc; void* vtable; uint64_t rest; };
static_assert(sizeof(Source) == 0x20);
constexpr int64_t kNoSource = -1, kSharedSource = 4;
struct Sources { Source still, moving; };   // moving: its placeholder is the still one

// gpui's ElementId: 2 = Name, an inline string here (its length, then its letters), so that nothing has to be freed
struct Id { uint8_t kind; uint8_t pad[7]; uint8_t name[0x18]; uint64_t rest; };
static_assert(sizeof(Id) == 0x28);

struct AvatarLayout { size_t size, scale, id; };     // size: as in the map
struct NameLayout { size_t size, weight, loops, animate, effect, font; };
constexpr AvatarLayout kAvatars[] = {{0x180, 0x17b, 0x70}, {0x1c0, 0x1bb, 0x98}, {0x1c8, 0x1c3, 0xa0}};
constexpr NameLayout kNames[] = {{0x110, 0xf4, 0x100, 0x107, 0x108, 0x109}, {0x118, 0xfc, 0x108, 0x10f, 0x110, 0x111},
                                 {0x10118, 0xfc, 0x108, 0x110, 0x112, 0x113}};
// The same in every layout
constexpr size_t kPicture = 0, kDecoration = 0x20, kMovingDecoration = 0x40, kDecorationMoves = 0x60;
constexpr size_t kColors = 0x10, kLineHeight = 0x70, kFontSize = 0x78;

template <class T, size_t N>
const T* layout(const T (&all)[N], int64_t size) {
    for (const T& l : all) if ((int64_t)l.size == size) return &l;
    return nullptr;
}

// The place of a size in mana's AvatarSize, -1 for one that Discord doesn't have.
inline int avatar_scale(double px) {
    static constexpr int kSizes[] = {16, 20, 24, 32, 40, 44, 48, 56, 72, 80, 96, 120, 152};
    for (int i = 0; i < 13; i++) if (kSizes[i] == px) return i;
    return -1;
}

// Only pictures of Discord's own CDN, whatever a plugin asks for.
inline bool cdn_picture(const char* url, size_t n) {
    static constexpr char kHost[] = "https://cdn.discordapp.com/";
    if (n < sizeof kHost || n > 512 || memcmp(url, kHost, sizeof kHost - 1)) return false;
    for (size_t i = 0; i < n; i++) if (url[i] <= ' ' || url[i] > '~' || url[i] == '\\' || url[i] == '"') return false;
    return true;
}

// The gpui id of an element: the look's own (cinder/ui.js: one for each set of pictures) and whether it moves. Discord
// keeps the frame a picture is at under it, which a still picture has nothing to do with. An id of up
// to 23 bytes is kept inline; a longer one is none.
inline std::string element_id(const std::string& own, bool moves) {
    return own.empty() || own.size() > 22 ? std::string() : own + (moves ? 'm' : 's');
}

// s: element_id()'s, at most 23 bytes
inline Id make_id(const std::string& s) {
    Id id{};
    id.kind = 2;
    id.name[0] = (uint8_t)(s.size() < 24 ? s.size() : 23);
    memcpy(id.name + 1, s.data(), id.name[0]);
    return id;
}

// display_name_styles.effect_id -> Discord's effect: 0 plain, 1 gradient, then neon, toon, pop, glow and what
// follows. One that Discord doesn't know yet is a gradient where there are several colours.
inline uint8_t name_effect(int64_t id, size_t colors) {
    if (id >= 2 && id <= 8) return (uint8_t)(id - 1);
    return id != 1 && colors > 1 ? 1 : 0;
}
// display_name_styles.font_id -> Discord's font. All twelve that it has: 3 Cherry Bomb, 4 Chicle, 6 MuseoModerno,
// 7 Neo Castel, 8 Pixelify, 10 Sinistre, 12 Zilla Slab, 13 Playpen Sans, 14 Orbitron, 15 New Rocker, 16 Kalam,
// 17 Hexagon. 0, its usual one, for any other number, as in its own table.
inline uint8_t name_font(int64_t id) {
    static constexpr uint8_t kFonts[] = {1, 2, 0, 3, 4, 5, 0, 6, 0, 7, 8, 9, 10, 11, 12};
    return id >= 3 && id < 3 + (int64_t)sizeof kFonts ? kFonts[id - 3] : 0;
}

inline void put(uint8_t* at, const void* v, size_t n) { memcpy(at, v, n); }
inline void put_some(uint8_t* at, float v) { const uint32_t some = 1; put(at, &some, 4); put(at + 4, &v, 4); }

// Into an Avatar that its constructor has just filled: nothing in the places written here has to be freed.
// Every Source given is the caller's own reference and belongs to the Avatar afterwards.
// The id is what makes it move: only an Avatar that has one names its pictures, and gpui keeps the frame a picture is
// at under its name. Without one it draws the first frame every time.
inline void fill_avatar(uint8_t* a, const AvatarLayout& l, const Id& id, int scale, const Source& face, const Source* deco, const Source* moving_deco) {
    put(a + kPicture, &face, sizeof face);
    if (deco) put(a + kDecoration, deco, sizeof *deco);
    if (deco && moving_deco) { put(a + kMovingDecoration, moving_deco, sizeof *moving_deco); a[kDecorationMoves] = 1; }
    put(a + l.id, &id, sizeof id);
    a[l.scale] = (uint8_t)scale;
}

// colors: n of 0xRRGGBB in Discord's allocator, which the DisplayName frees.
inline void fill_name(uint8_t* d, const NameLayout& l, uint32_t* colors, size_t n, uint8_t effect, uint8_t font, bool moves,
                      float size, float line, int weight) {
    const struct { uint64_t cap; uint32_t* ptr; uint64_t len; } vec = {n, colors, n};
    if (n) put(d + kColors, &vec, sizeof vec);
    put_some(d + kLineHeight, line);
    put_some(d + kFontSize, size);
    const uint16_t w[2] = {1, (uint16_t)weight};
    if (weight > 0) put(d + l.weight, w, sizeof w);
    d[l.loops] = 1;
    d[l.animate] = moves ? 2 : 1;
    d[l.effect] = effect;
    d[l.font] = font;
}

}  // namespace look
