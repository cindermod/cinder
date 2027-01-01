// Discord's own Avatar and DisplayName inside Cinder's windows (ui/user_look.h). Discord loads the pictures, keeps
// their frames within its own limits and asks for the next frame itself: only while the window is in front, and not
// with reduced motion. Nothing here runs or waits while no such element is drawn.
//
// All of it is optional: the avatar and the name are looked up apart, each needs the map's size of its struct to be
// one of user_look_layout.h's, and a fault in one turns only that one off. Then the tree shows Cinder's own still look.
// Everything runs on Discord's UI thread, inside a render.
#if defined(_WIN32) && !defined(_M_ARM64)
#include <windows.h>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "ui/user_look.h"
#include "ui/user_look_layout.h"
#include "ui/ui_scale.h"

using namespace look;

namespace {

struct Text { uint8_t tag; uint8_t pad[7]; const char* ptr; size_t len; };   // SharedString, static
static_assert(sizeof(Text) == 0x18);
struct Place { const char* file; size_t len; uint32_t line, col; };
constexpr char kFile[] = "cinder";
const Place kHere = {kFile, sizeof kFile - 1, 1, 1};

using New = void* (*)(void* out, const Text* name);
using NewWithId = void* (*)(void* out, const Id* id, const Text* name);
using IntoAny = void* (*)(void* out, void* self, const Place* at);
using Pictures = void* (*)(Sources* out, const char* still, size_t still_len, const char* moving, size_t moving_len, float px);

New g_avatar_new;
IntoAny g_avatar_any, g_name_any;
Pictures g_pictures;
NewWithId g_name_new;
void* (*g_alloc)(size_t align, size_t size);
const AvatarLayout* g_avatar = nullptr;   // null: off
const NameLayout* g_name = nullptr;

Text text(const char* s) { Text t{}; t.tag = 0x18; t.ptr = s; t.len = strlen(s); return t; }

// The sources of an address pair, made once and shared by every redraw: they hold the address and how to load it,
// not the picture. One reference stays here for good, so their number has a limit; past it, new people stand still.
struct Kept { Sources s; ULONGLONG since; };
std::unordered_map<std::string, Kept> g_kept;
constexpr size_t kKeptMost = 512;
constexpr float kDecorationSize = 1.2f;   // of the avatar's, as Discord's profile asks for it
constexpr ULONGLONG kEarly = 1500;   // ms in which Discord may still be loading: Cinder's still look stays under it

bool make_sources(Sources* out, const char* still, size_t sn, const char* moving, size_t mn, float px) {
    SEH_TRY { g_pictures(out, still, sn, moving, mn, px); return true; }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

const Kept* sources(const std::string& still, const std::string& moving, float px, const char* (*keep)(const std::string&)) {
    if (!cdn_picture(still.data(), still.size()) || (!moving.empty() && !cdn_picture(moving.data(), moving.size()))) return nullptr;
    const std::string key = std::to_string((int)px) + " " + still + " " + moving;
    auto it = g_kept.find(key);
    if (it != g_kept.end()) return &it->second;
    if (g_kept.size() >= kKeptMost) return nullptr;
    const char* s = keep(still);
    const char* m = moving.empty() ? nullptr : keep(moving);
    if (!*s || (m && !*m)) return nullptr;   // no room for new texts any more
    Kept k{};
    k.s.still.kind = k.s.moving.kind = kNoSource;
    if (!make_sources(&k.s, s, still.size(), m, moving.size(), px)) {
        g_avatar = nullptr;
        vp_log("user look: Discord's picture helper failed, avatars stand still");
        return nullptr;
    }
    if (k.s.still.kind != kSharedSource || !k.s.still.arc || (m && (k.s.moving.kind != kSharedSource || !k.s.moving.arc))) {
        g_avatar = nullptr;
        vp_log("user look: Discord's pictures have another form, avatars stand still");
        return nullptr;
    }
    k.since = GetTickCount64();
    return &g_kept.emplace(key, k).first->second;
}

// Arc::clone
Source share(const Source& s) { InterlockedIncrement64(s.arc); return s; }

bool build_avatar(const Id* id, const Text* name, const AvatarLayout* l, int scale, const Source* face, const Source* deco, const Source* moving, void* any_out) {
    alignas(16) uint8_t a[kMost];
    SEH_TRY {
        g_avatar_new(a, name);
        const Source f = share(*face);
        if (deco) share(*deco);
        if (moving) share(*moving);
        fill_avatar(a, *l, *id, scale, f, deco, moving);
        g_avatar_any(any_out, a, &kHere);
        return true;
    }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

struct NameLook { uint32_t colors[16]; size_t n; uint8_t effect, font; bool moves; float size, line; int weight; };

bool build_name(const Id* id, const Text* name, const NameLayout* l, const NameLook* n, void* any_out) {
    alignas(16) uint8_t d[kMost];
    SEH_TRY {
        uint32_t* colors = nullptr;
        if (n->n) {
            colors = (uint32_t*)g_alloc(4, n->n * 4);
            if (!colors) return false;
            memcpy(colors, n->colors, n->n * 4);
        }
        g_name_new(d, id, name);
        fill_name(d, *l, colors, n->n, n->effect, n->font, n->moves, n->size, n->line, n->weight);
        g_name_any(any_out, d, &kHere);
        return true;
    }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

std::string str(const nlohmann::json& n, const char* k) {
    auto it = n.find(k);
    return it != n.end() && it->is_string() ? it->get<std::string>() : std::string();
}
double number(const nlohmann::json& n, const char* k, double none) {
    auto it = n.find(k);
    return it != n.end() && it->is_number() ? it->get<double>() : none;
}

bool avatar(const nlohmann::json& n, const char* name, bool moves, const char* (*keep)(const std::string&), void* any_out, bool* early) {
    const AvatarLayout* l = g_avatar;
    const double px = number(n, "size", 0);
    const int scale = avatar_scale(px);
    const std::string id = user_look_id(n, moves);
    if (!l || scale < 0 || id.empty()) return false;
    const Kept* face = sources(str(n, "face"), str(n, "faceMoves"), (float)px, keep);
    if (!face) return false;
    const std::string deco_url = str(n, "deco");
    const Kept* deco = deco_url.empty() ? nullptr : sources(deco_url, str(n, "decoMoves"), (float)px * kDecorationSize, keep);
    if (!deco_url.empty() && !deco) return false;   // rather the still look with it than a moving one without
    const Text t = text(name);
    const Id eid = make_id(id);
    const bool face_moves = moves && face->s.moving.kind == kSharedSource, deco_moves = moves && deco && deco->s.moving.kind == kSharedSource;
    if (!build_avatar(&eid, &t, l, scale, face_moves ? &face->s.moving : &face->s.still, deco ? &deco->s.still : nullptr,
                      deco_moves ? &deco->s.moving : nullptr, any_out)) {
        g_avatar = nullptr;
        vp_log("user look: Discord's avatar failed, avatars stand still");
        return false;
    }
    // What Discord was given, for a picture that doesn't move all the same: no names and no addresses
    static std::unordered_set<std::string> said;
    if (said.size() < 24 && said.insert(id).second)
        vp_log("user look: avatar %d: %d px, picture %s, decoration %s, with an id of its own", (int)said.size(), (int)px, face_moves ? "moves" : "still",
               !deco ? "none" : deco_moves ? "moves" : "still");
    const ULONGLONG now = GetTickCount64();
    *early = now - face->since < kEarly || (deco && now - deco->since < kEarly);
    return true;
}

bool styled_name(const nlohmann::json& n, const char* name, bool moves, void* any_out) {
    const NameLayout* l = g_name;
    const std::string id = user_look_id(n, moves);
    if (!l || id.empty()) return false;
    NameLook look{};
    auto colors = n.find("colors");
    if (colors == n.end() || !colors->is_array()) return false;
    for (const auto& c : *colors) {
        if (look.n == 16) break;
        if (c.is_number_integer() && c.get<int64_t>() >= 0 && c.get<int64_t>() <= 0xffffff) look.colors[look.n++] = c.get<uint32_t>();
    }
    const double size = number(n, "size", 0), line = number(n, "line", 0), weight = number(n, "weight", 0);
    if (!(size >= 4 && size <= 200) || !(line >= size && line <= 400) || !(weight >= 0 && weight <= 1000)) return false;
    look.effect = name_effect((int64_t)number(n, "effect", 0), look.n);
    look.font = name_font((int64_t)number(n, "font", 0));
    look.moves = moves;
    look.size = (float)size * ui_scale();
    look.line = (float)line * ui_scale();
    look.weight = (int)weight;
    const Id eid = make_id(id);
    const Text t = text(name);
    if (build_name(&eid, &t, l, &look, any_out)) return true;
    g_name = nullptr;
    vp_log("user look: Discord's display name failed, names have their colours only");
    return false;
}

template <class F>
bool have(F& to, const char* name) { to = (F)cinder_symbol_opt(name); return to != nullptr; }

}  // namespace

void user_look_init(void* (*alloc)(size_t align, size_t size)) {
    static bool done = false;
    if (done) return;
    done = true;
    g_alloc = alloc;
    // every one of them is asked for, so that the log and the map's checks see each
    const bool a = have(g_avatar_new, "look_avatar_new") & have(g_avatar_any, "look_avatar_into_any") & have(g_pictures, "look_pictures");
    const bool n = have(g_name_new, "look_name_new") & have(g_name_any, "look_name_into_any");
    if (a) g_avatar = layout(kAvatars, cinder_field_opt("look_avatar_size", 0));
    if (n && alloc) g_name = layout(kNames, cinder_field_opt("look_name_size", 0));
    vp_log("user look: avatars %s, names %s", g_avatar ? "move" : "stand still (not in this map)", g_name ? "as in Discord" : "in their colours (not in this map)");
}

std::string user_look_id(const nlohmann::json& node, bool moves) { return element_id(str(node, "id"), moves); }

bool user_look_element(const nlohmann::json& node, bool moves, const char* (*keep)(const std::string&), void* any_out, bool* early) {
    const std::string kind = str(node, "k");
    const bool is_avatar = kind == "avatar";
    if (is_avatar ? !g_avatar : kind != "name" || !g_name) return false;
    const std::string said = str(node, "name");
    if (said.empty() || said.size() > 512 || said.find('\0') != std::string::npos) return false;
    const char* name = keep(said);
    if (!*name) return false;
    return is_avatar ? avatar(node, name, moves, keep, any_out, early) : styled_name(node, name, moves, any_out);
}
#endif
