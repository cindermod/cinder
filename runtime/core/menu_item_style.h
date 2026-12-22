// Where a Phoenix menu item keeps its icon and its danger variant, learned from items Phoenix built.
// core/context_menu.cpp uses it; no Phoenix or Windows types, so test/menu_item_style_test.cpp runs
// anywhere.
//
// The icon is a u16 index into the icon enum (0xffff = none). Many stock items have an icon known by
// name, and any two of them prove the field: the one offset where each holds its own icon. No single
// item is needed for it, as a menu may have no "delete" (someone else's message), no "report" (your
// own) or no "reply" (a channel you cannot write in). The variant (0 plain, 2 danger) does need a
// red item.
#pragma once
#include <cstdint>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <vector>

constexpr uint16_t kMenuIconNone = 0xffff;

// The icon Phoenix gives a stock message item, by name; null if not known. An entry that no longer
// holds on some build matches nowhere and proves nothing.
inline const char* menu_stock_icon(const char* id) {
    static const struct { const char *id, *icon; } kStock[] = {
        {"reply", "ArrowAngleLeftUp"}, {"forward", "ArrowAngleRightUp"}, {"edit", "Pencil"},
        {"copy-text", "Copy"},         {"copy-link", "Link"},            {"pin", "Pin"},
        {"copy-id", "Id"},             {"delete", "Trash"},              {"report", "Flag"},
    };
    for (const auto& s : kStock)
        if (!strcmp(s.id, id)) return s.icon;
    return nullptr;
}

inline bool menu_danger_id(const char* id) { return !strcmp(id, "delete") || !strcmp(id, "report"); }

// The icon's offset by item size, from the item template of the builds read so far (`mov word
// [content + 0x1d8], 0xffff` on the 0x220-byte item, content = item + 0x20); 0 = not known. Only
// used on an item that shows none there (menu_fresh_has_no_icon).
inline size_t menu_icon_by_size(size_t item_size) {
    return item_size == 0x210 ? 0x1e8 : item_size == 0x220 ? 0x1f8 : 0;
}

inline uint16_t menu_u16(const uint8_t* p) { uint16_t v; memcpy(&v, p, sizeof v); return v; }

// A fresh item, built into zeroed memory, holds "no icon" there.
inline bool menu_fresh_has_no_icon(const uint8_t* item, size_t icon) {
    return icon && menu_u16(item + icon) == kMenuIconNone;
}

class MenuStyleLearner {
public:
    // One item as Phoenix built it, `size` bytes; the fields lie in [from, size). `icon` is the index
    // of its known icon (-1 = not known: the item is of no use for this).
    void see(const char* id, int icon, const uint8_t* item, size_t from, size_t size) {
        if (icon < 0 || !ids_.insert(id).second) return;
        Bytes b(item, item + size);
        for (size_t o = from; o + 2 <= size; o += 2)
            if (menu_u16(item + o) == icon) hits_[o].insert(icon);
        (menu_danger_id(id) ? danger_ : plain_).push_back(std::move(b));
        if (!icon_) learn_icon();
        if (icon_ && !variant_) learn_variant();
    }
    size_t icon() const { return icon_; }         // 0 = not known yet
    size_t variant() const { return variant_; }   // 0 = not known yet

private:
    using Bytes = std::vector<uint8_t>;
    // The offset where the most items hold their own icon, if at least two different icons do and no
    // other offset ties with it.
    void learn_icon() {
        size_t best = 0, n = 0;
        bool tie = false;
        for (const auto& [o, icons] : hits_) {
            if (icons.size() > n) { best = o; n = icons.size(); tie = false; }
            else if (icons.size() == n) tie = true;
        }
        if (n >= 2 && !tie) icon_ = best;
    }
    // The byte that is 0 in every plain item and 2 in every red one; it sits 0x15 or 0x16 bytes after
    // the icon on the builds read so far, so the nearest to that of several.
    void learn_variant() {
        if (plain_.empty() || danger_.empty()) return;
        size_t best = 0;
        auto far = [&](size_t o) { size_t at = icon_ + 0x15; return o > at ? o - at : at - o; };
        for (size_t o = icon_ + 2; o < plain_[0].size() && o < icon_ + 0x40; o++) {
            bool ok = true;
            for (const auto& p : plain_) ok = ok && p[o] == 0;
            for (const auto& d : danger_) ok = ok && d[o] == 2;
            if (ok && (!best || far(o) < far(best))) best = o;
        }
        variant_ = best;
    }

    std::set<std::string> ids_;
    std::map<size_t, std::set<int>> hits_;   // offset -> the icons found there, each its own item's
    std::vector<Bytes> plain_, danger_;
    size_t icon_ = 0, variant_ = 0;
};
