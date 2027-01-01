// core/menu_items.h: plugin menu items read from the JSON js/cinder.js makes. A value of the wrong
// type (a plugin's phoenixAction, an icon's cinderIcon) must read as missing, never throw, and leave
// the items around it as they are.
#include "core/menu_items.h"
#include <cstdio>
#include <exception>
#include <random>
#include <string>

static int bad = 0, total = 0;
// fn() says whether the check holds; one that throws fails (with the old reads it did).
template <class F> static void check(const char* what, F fn) {
    bool ok = false;
    total++;
    try { ok = fn(); } catch (const std::exception& e) { printf("    threw: %s\n", e.what()); }
    if (!ok) { bad++; printf("FAIL %s\n", what); } else printf("PASS %s\n", what);
}

// [first, an item whose phoenixAction is `action`, last]: the middle one is there and disabled,
// the two around it are there, enabled and in order.
static void broken_between(const char* what, const std::string& action) {
    std::string text = R"([{"plugin":"Alice","id":"first","label":"First","icon":"Eye","danger":false,"disabled":false},)"
                       R"({"plugin":"Alice","id":"middle","label":"Middle","disabled":false,"phoenixAction":)" + action + "},"
                       R"({"plugin":"Bob","id":"last","label":"Last","danger":true,"disabled":false}])";
    check(what, [&] {
        auto items = menu_json_nav_items(text);
        return items.size() == 3 &&
               items[0].id == "first" && items[0].label == "First" && items[0].icon == "Eye" && !items[0].disabled && items[0].phoenix.empty() &&
               items[1].id == "middle" && items[1].label == "Middle" && items[1].disabled &&
               items[2].id == "last" && items[2].plugin == "Bob" && items[2].danger && !items[2].disabled;
    });
}

static nlohmann::json random_value(std::mt19937& rng, int depth) {
    switch (rng() % (depth > 2 ? 5 : 7)) {
    case 0: return (int)(rng() % 2000) - 1000;
    case 1: return rng() % 2 == 0;
    case 2: return nullptr;
    case 3: return (double)(rng() % 1000) / 7.0;
    case 4: { static const char* s[] = {"", "openUserProfile", "100000000000000001", "x", "-1", "99999999999999999999"}; return s[rng() % 6]; }
    case 5: { auto a = nlohmann::json::array(); for (int k = rng() % 3; k > 0; k--) a.push_back(random_value(rng, depth + 1)); return a; }
    default: {
        static const char* keys[] = {"plugin", "id", "label", "icon", "danger", "disabled", "after", "phoenixAction",
                                     "type", "userId", "guildId", "channelId", "cinderIcon"};
        auto o = nlohmann::json::object();
        for (int k = rng() % 6; k > 0; k--) o[keys[rng() % 13]] = random_value(rng, depth + 1);
        return o;
    }
    }
}

// menu_emoji_from_url on the three words of an Option<String>; the id, 0 for none.
static uint64_t emoji_of(uint64_t capacity, const std::string& url, bool* animated = nullptr) {
    uint64_t words[3] = {capacity, (uint64_t)url.data(), url.size()}, id = 0;
    bool moves = false;
    auto read = [](const void* from, void* to, size_t n) { memcpy(to, from, n); return true; };
    if (!menu_emoji_from_url((uint64_t)words, read, id, moves)) return 0;
    if (animated) *animated = moves;
    return id;
}

int main() {
    setvbuf(stdout, nullptr, _IONBF, 0);
    // The review's case and its relatives: a type that isn't a string, or isn't known.
    broken_between("phoenixAction {type: null} is disabled, its neighbours work", R"({"type":null})");
    broken_between("phoenixAction {type: 5}", R"({"type":5})");
    broken_between("phoenixAction {type: true}", R"({"type":true})");
    broken_between("phoenixAction {type: []}", R"({"type":[]})");
    broken_between("phoenixAction {type: {}}", R"({"type":{}})");
    broken_between("phoenixAction of an unknown type", R"({"type":"openSomethingElse","userId":"100000000000000001","guildId":"100000000000000002","channelId":"100000000000000003"})");
    broken_between("phoenixAction without a type", R"({"userId":"100000000000000001"})");
    broken_between("phoenixAction openUserProfile without a user", R"({"type":"openUserProfile","guildId":"100000000000000002","channelId":"100000000000000003"})");
    broken_between("phoenixAction openUserProfile with a server that isn't one", R"({"type":"openUserProfile","userId":"100000000000000001","guildId":"@me","channelId":"100000000000000003"})");
    broken_between("phoenixAction openUserProfile with a channel that isn't one", R"({"type":"openUserProfile","userId":"100000000000000001","guildId":"100000000000000002","channelId":0})");
    broken_between("phoenixAction openUserProfile with an id that isn't one", R"({"type":"openUserProfile","userId":"12a","guildId":"100000000000000002","channelId":"100000000000000003"})");
    broken_between("phoenixAction openUserProfile with an id of null", R"({"type":"openUserProfile","userId":null,"guildId":"100000000000000002","channelId":"100000000000000003"})");
    broken_between("phoenixAction openUserProfile with a negative id", R"({"type":"openUserProfile","userId":-1,"guildId":"100000000000000002","channelId":"100000000000000003"})");
    broken_between("phoenixAction openUserProfile with an id too large", R"({"type":"openUserProfile","userId":"99999999999999999999","guildId":"100000000000000002","channelId":"100000000000000003"})");
    broken_between("phoenixAction that is an array", "[1,2]");
    broken_between("phoenixAction that is a string", R"("openUserProfile")");
    broken_between("phoenixAction that is a number", "7");

    check("a well-formed openUserProfile stays enabled and keeps its ids (strings or numbers)", [] {
        auto items = menu_json_nav_items(R"([{"plugin":"Alice","id":"p","label":"Profile","phoenixAction":)"
                                         R"({"type":"openUserProfile","userId":"100000000000000001","guildId":100000000000000002,"channelId":"100000000000000003"}}])");
        if (items.size() != 1 || items[0].disabled || items[0].phoenix.empty()) return false;
        auto j = nlohmann::json::parse(items[0].phoenix, nullptr, false);
        return menu_phoenix_action_wellformed(j) && menu_json_id(j, "userId") == 100000000000000001ull &&
               menu_json_id(j, "guildId") == 100000000000000002ull && menu_json_id(j, "channelId") == 100000000000000003ull;
    });
    check("a profile without a server or channel: only where Phoenix opens one so (Linux)", [] {
        const char* const ways[] = {R"({"type":"openUserProfile","userId":"100000000000000001"})",
                                    R"({"type":"openUserProfile","userId":"100000000000000001","guildId":null,"channelId":null})",
                                    R"({"type":"openUserProfile","userId":"100000000000000001","guildId":"100000000000000002"})",
                                    R"({"type":"openUserProfile","userId":"100000000000000001","channelId":"100000000000000003"})"};
        for (const char* way : ways) {
            auto j = nlohmann::json::parse(way);
            if (!menu_phoenix_action_wellformed(j, true) || menu_phoenix_action_wellformed(j, false)) return false;
#if defined(__linux__)
            const bool here = true;
#else
            const bool here = false;
#endif
            auto items = menu_json_nav_items(std::string(R"([{"plugin":"Alice","id":"p","phoenixAction":)") + way + "}]");
            if (items.size() != 1 || items[0].disabled == here) return false;
        }
        return true;
    });
    check("phoenixAction null is no phoenixAction", [] {
        auto items = menu_json_nav_items(R"([{"plugin":"Alice","id":"p","phoenixAction":null}])");
        return items.size() == 1 && !items[0].disabled && items[0].phoenix.empty();
    });
    check("fields of the wrong type read as missing, the next items stay", [] {
        // Values the JS side passes on from the plugin as it wrote them (an icon's cinderIcon), or that could go wrong.
        auto items = menu_json_nav_items(R"([{"plugin":"Alice","id":"a","label":null,"icon":5,"danger":"yes","disabled":1,"after":[]},)"
                                         R"({"plugin":"Alice","id":"b","icon":{"cinderIcon":"Eye"}},)"
                                         R"({"plugin":"Alice","id":"c","label":"C"}])");
        return items.size() == 3 && items[0].label.empty() && items[0].icon.empty() && !items[0].danger && !items[0].disabled &&
               items[0].after.empty() && items[1].icon.empty() && items[2].label == "C";
    });
    check("items without a plugin or an id (or not objects) are left out, the others kept", [] {
        auto items = menu_json_nav_items(R"([{"plugin":5,"id":"a"},{"plugin":"Alice","id":null},{"plugin":"Alice"},7,"x",null,[],)"
                                         R"({"plugin":"Alice","id":"kept"}])");
        return items.size() == 1 && items[0].id == "kept";
    });
    check("the id for Phoenix is the item's own, also when its click has another", [] {
        auto items = menu_json_nav_items(R"([{"plugin":"Alice","id":"c-action-7","shown":"copy"},{"plugin":"Alice","id":"b"},{"plugin":"Alice","id":"c","shown":5}])");
        return items.size() == 3 && items[0].id == "c-action-7" && items[0].shown == "copy" && items[1].shown == "b" && items[2].shown == "c";
    });
    check("text that isn't an array gives no items", [] {
        return menu_json_nav_items("{\"plugin\":\"Alice\",\"id\":\"a\"}").empty() && menu_json_nav_items("").empty() &&
               menu_json_nav_items("[{").empty();
    });
    check("a value that isn't an object gives an empty item", [] {
        MenuJsonItem m = menu_json_item(nlohmann::json(5));
        return m.id.empty() && m.plugin.empty() && !m.disabled;
    });

    // The emoji picker's emoji, by its image URL.
    const std::string still = "https://cdn.discordapp.com/emojis/123.webp";
    check("a custom emoji's id", [&] { bool a = true; return emoji_of(still.size(), still, &a) == 123 && !a; });
    check("an animated emoji", [&] {
        const std::string gif = "https://cdn.discordapp.com/emojis/123.gif?size=32", webp = still + "?size=32&animated=true";
        bool a = false, b = false;
        return emoji_of(gif.size(), gif, &a) == 123 && a && emoji_of(webp.size() + 9, webp, &b) == 123 && b;
    });
    check("no URL, with another emoji's left behind it: none", [&] { return emoji_of(UINT64_MAX, still) == 0; });
    check("a capacity no string has, or one below the length: none", [&] { return emoji_of(1ull << 63, still) == 0 && emoji_of(5, still) == 0; });
    check("a URL without an emoji: none", [&] { const std::string x = "https://cdn.discordapp.com/icons/123.webp"; return emoji_of(x.size(), x) == 0; });

    // What a Linux menu builder gets: only ids give a menu plugin items.
    const uint64_t user = 100000000000000001, guild = 100000000000000002, pointer = 0x7ffd12345678;
    check("ids: a user, with and without a server", [&] { return menu_ids_ok(user, 0, 0) && menu_ids_ok(user, 1, guild); });
    check("ids: only the tag's low byte says there is a server", [&] { return menu_ids_ok(user, 0xabcd00, pointer) && !menu_ids_ok(user, 0xabcd01, pointer); });
    check("ids: no user", [&] { return !menu_ids_ok(0, 0, 0) && !menu_ids_ok(pointer, 1, guild) && !menu_ids_ok(~0ull, 1, guild); });
    check("ids: a server that is none", [&] { return !menu_ids_ok(user, 1, 0) && !menu_ids_ok(user, 1, pointer); });
    check("ids: a count, a pointer and all bits are none", [&] { return !menu_is_id(3) && !menu_is_id(pointer) && !menu_is_id(~0ull) && menu_is_id(user); });

    // Random items: nothing throws. 3000 menus of up to 5 items each, a fixed seed.
    std::mt19937 rng(20261223);
    int threw = 0;
    for (int n = 0; n < 3000; n++) {
        auto arr = nlohmann::json::array();
        for (int k = rng() % 6; k > 0; k--) arr.push_back(random_value(rng, 0));
        try {
            for (const auto& it : arr) {
                MenuJsonItem m = menu_json_item(it);
                if (!m.phoenix.empty()) (void)menu_phoenix_action_wellformed(nlohmann::json::parse(m.phoenix, nullptr, false));
            }
            (void)menu_json_nav_items(arr.dump());
        } catch (...) {
            if (threw++ < 5) printf("    threw on %s\n", arr.dump().c_str());
        }
    }
    check("fuzz: 3000 random menus read without throwing", [&] { return threw == 0; });

    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
