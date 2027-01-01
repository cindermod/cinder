// ui/nav_menus.cpp on Linux: what a plugin opens (its own context menu, a user's profile), against
// stand-ins for Phoenix's functions. The two openers are assembly that starts as Phoenix's do on
// 2.0.101989 and takes its arguments from the same registers, so a wrong order shows here.
//   nav_opens_test known   both openers there
//   nav_opens_test none    a build without them
//   nav_opens_test other   no menu opener, and a profile opener that starts in another way: not called
// Run from runtime/: sh test/nav_opens_test.sh
#include "ui/nav_menus.cpp"

#include <cstdarg>
#include <cstdlib>

static int g_checks = 0, g_bad = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_bad++; printf("FAIL %s\n", what); }
}

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char line[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    g_log += std::string(line) + "\n";
}

// ---- Phoenix
constexpr size_t kItem = 0x220, kLabelAt = 0xb0, kIdAt = 0xc8;   // as core/menu_layout.h has them for that size
static char g_ws, g_app, g_window;

// RawVec::grow_one(&vec) for 0x220-byte items, as nav_menus.cpp reads its size.
extern "C" void grow_c(u64* vec) {
    u64 cap = vec[0] ? vec[0] * 2 : 4;
    vec[1] = (u64)realloc(vec[0] ? (void*)vec[1] : nullptr, cap * kItem);
    vec[0] = cap;
}
extern "C" void phoenix_grow();
asm(".text\nphoenix_grow: push %rax; mov (%rdi), %rsi; mov $1, %edx; mov $8, %ecx; mov $0x220, %r8d; call grow_c; pop %rax; ret");

struct Opened { const void* ws = nullptr; std::string key; u64 cap = 0, len = 0; std::vector<std::string> ids; const void* app = nullptr; float x = 0, y = 0; int times = 0; };
static Opened g_menu;
extern "C" void menu_c(const void* ws, const u64* key, const u64* items, const void* app, float x, float y) {
    g_menu = {ws, std::string((const char*)key[0], key[1]), items[0], items[2], {}, app, x, y, g_menu.times + 1};
    for (u64 i = 0; i < items[2]; i++) g_menu.ids.push_back((const char*)(items[1] + i * kItem + kIdAt));
    free((void*)items[1]);   // moved in
}
extern "C" void phoenix_menu();
asm(".text\nphoenix_menu: sub $0x48, %rsp; lea 8(%rsp), %r8; movss %xmm0, (%r8); movss %xmm1, 4(%r8); mov 0x10(%rsi), %r9; call menu_c; add $0x48, %rsp; ret");

struct Profile { const void* ws = nullptr; ProfileRequest req{}; const void* window = nullptr; const void* app = nullptr; int times = 0; };
static Profile g_profile;
extern "C" void profile_c(const void* ws, const ProfileRequest* req, const void* window, const void* app) { g_profile = {ws, *req, window, app, g_profile.times + 1}; }
extern "C" void phoenix_profile();
asm(".text\nphoenix_profile: push %rbx; sub $0x70, %rsp; mov %rdi, %r8; mov (%rcx), %r9; mov $0xd, %ecx; mov %rsp, %rdi; rep movsq; "
    "mov %r8, %rdi; mov %rsp, %rsi; mov %r9, %rcx; call profile_c; add $0x70, %rsp; pop %rbx; ret");
extern "C" void phoenix_other();
asm(".text\nphoenix_other: ud2; .fill 0x100, 1, 0x90");

struct RcBox { u64 strong, weak, value; };
static uint8_t* item_new(uint8_t* out, const uint8_t* label, u64, u64, u64 capture) {
    static RcBox boxes[64];
    static int n = 0;
    static u64 vtable[6];
    RcBox* rc = &boxes[n++ % 64];
    *rc = {1, 1, capture};
    *(u64*)out = 2;
    *(void**)(out + kAData) = rc;
    *(void**)(out + kAVtable) = vtable;
    memcpy(out + kLabelAt, label, 24);
    out[kIdAt] = 0xff;
    return out;
}
static R20 plain(ARGS20) { return {}; }
static void smol_new(void* out, const char* p, size_t n) {
    static std::string kept;
    kept.assign(p, n);
    ((u64*)out)[0] = (u64)kept.data(), ((u64*)out)[1] = n, ((u64*)out)[2] = 0;
}

// ---- the rest of Cinder
static std::string g_build;
uint8_t* cinder_exe_base() { return (uint8_t*)&phoenix_other; }
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    if (n == "menu_item_new_inner") return (uint8_t*)&item_new;
    if (n == "menu_items_grow") return (uint8_t*)&phoenix_grow;
    if (n == "menu_finish") return (uint8_t*)&plain;
    if (g_build == "none" || (n != "context_menu_open" && n != "user_profile_open")) return nullptr;
    if (n == "context_menu_open") return g_build == "known" ? (uint8_t*)&phoenix_menu : nullptr;
    return g_build == "known" ? (uint8_t*)&phoenix_profile : (uint8_t*)&phoenix_other;
}
uint8_t* cinder_symbol_unchecked(const char* name) { return cinder_symbol_opt(name); }
int64_t cinder_field_opt(const char* name, int64_t absent) { return !strcmp(name, "menu_user_by_kind") ? 1 : absent; }
bool cinder_is_baseline() { return false; }
bool cinder_plugin_enabled(const char*, bool) { return true; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID, LPVOID* orig) { *orig = target; return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
static std::string g_items;
std::string cinder_js_nav_menu(const char*, uint64_t, uint64_t) { return g_items; }
void cinder_js_menu_action(const std::string&, const std::string&) {}
bool cinder_js_menu_action_current(const std::string&, const std::string&) { return true; }
void tooltip_note_menu() {}
int phoenix_icon(const std::string&) { return -1; }
std::vector<MenuItem> context_menu_message_items(uint64_t) { return {}; }
bool context_menu_layout_known() { return true; }
bool context_menu_adopt_layout(size_t, size_t, const uint8_t*, size_t) { return true; }
void context_menu_note_item_layout(const MenuItemLayout&) {}
bool context_menu_click_args(void**) { return false; }
static std::vector<MenuItem> g_made;
void context_menu_convert_item(uint8_t* out, const MenuItem& item) {
    g_made.push_back(item);
    snprintf((char*)out + kIdAt, 24, "%s", item.id.c_str());
}
static bool g_modals = true;
static int g_queued = 0;
bool modal_ready() { return g_modals; }
void* modal_key_new() { return (void*)&smol_new; }
static bool g_drawn = true;   // Phoenix has drawn its window
bool modal_run_ui_or(std::function<void(const void* ws, void* app, void* window)> fn, std::function<void()> late) {
    if (!g_modals) return false;
    g_queued++;
    if (g_drawn) fn(&g_ws, &g_app, &g_window);
    else if (late) late();
    return true;
}
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn) { return modal_run_ui_or(std::move(fn), nullptr); }
static std::string g_link;
void open_link_later(const std::string& url) { g_link = url; }

int main(int argc, char** argv) {
    g_build = argc > 1 ? argv[1] : "known";
    const bool known = g_build == "known";
    nav_menus_install();
    auto logged = [](const char* text) { return g_log.find(text) != std::string::npos; };
    check(logged("menus: plugins' own menus: ready") == known, "the log says that plugins can open menus");
    check(logged("menus: profiles open inside the client") == known, "the log says that profiles open");
    check(logged("openContextMenu off") == !known && logged("profiles open in the browser") == !known, "or that they can't");

    check(nav_menus_has("element") == known, "and plugins are told the same (menu.element)");

    g_items = R"([{"plugin":"Alice","id":"one","label":"One"},{"plugin":"Alice","id":"two","label":"Two"},{"plugin":"Alice","id":"three","label":"Three"},)"
              R"({"plugin":"Alice","id":"four","label":"Four"},{"plugin":"Alice","id":"profile","label":"Profile","phoenixAction":{"type":"openUserProfile",)"
              R"("userId":"100000000000000001","guildId":"100000000000000002"}}])";
    const bool opened = nav_menu_open("cinder-open:0", 12.5f, 40.0f);
    if (!known) {
        check(!opened && !g_queued && !g_menu.times, "no menu: false, and nothing waits for the UI thread");
        check(!nav_user_profile_ready() && !nav_open_user_profile(100000000000000001ull, 0, 0) && !g_queued && !g_profile.times, "no profile: false, so it opens in the browser");
        printf("nav opens (%s): %d checks, %d failed\n", g_build.c_str(), g_checks, g_bad);
        return g_bad != 0;
    }
    check(opened && g_menu.times == 1, "a plugin's menu opens once");
    check(g_menu.ws == &g_ws && g_menu.app == &g_app && g_menu.x == 12.5f && g_menu.y == 40.0f, "with the workspace, the App and the position");
    check(g_menu.key == "cinder-cinder-open:0", "under a key of its own");
    check(g_menu.len == 5 && g_menu.cap >= 5 && g_menu.ids == std::vector<std::string>{"one", "two", "three", "four", "profile"}, "with its items, in order");

    // the last item's action, as a click runs it
    check(!g_made.empty() && !g_made.back().disabled && g_made.back().action != nullptr, "a profile in a server alone can be opened");
    if (!g_made.empty() && g_made.back().action) g_made.back().action(0);
    const ProfileRequest& r = g_profile.req;
    check(g_profile.times == 1 && g_profile.ws == &g_ws && g_profile.app == &g_app && g_profile.window == &g_window, "the profile opener gets workspace, window and the Context's App");
    check(r.kind == 2 && r.user == 100000000000000001ull && r.has_guild == 1 && r.guild == 100000000000000002ull && !r.has_channel && !r.channel, "a user's profile in that server");
    check(r.from && !r.from_len && !r.flag, "with an empty slice for where it was opened from");

    check(nav_open_user_profile(100000000000000003ull, 0, 0) && g_profile.times == 2, "a profile with no server and no channel");
    check(r.user == 100000000000000003ull && !r.has_guild && !r.guild && !r.has_channel, "has neither in its request");
    check(!nav_open_user_profile(0, 0, 0) && g_profile.times == 2, "no user: nothing");

    g_items = "[]";
    Sleep(600);   // the items are kept for half a second
    nav_menu_open("cinder-open:0", 1, 1);
    check(g_menu.times == 1, "a menu without items doesn't open");

    check(g_link.empty(), "no profile went to the browser");
    g_drawn = false;   // a start that takes too long
    check(nav_open_user_profile(100000000000000001ull, 0, 0) && g_profile.times == 2 && g_link == "https://discord.com/users/100000000000000001",
          "a profile that waited in vain opens in the browser");
    g_drawn = true;

    g_modals = false;   // Phoenix's workspace isn't known yet
    check(!nav_user_profile_ready() && !nav_open_user_profile(100000000000000001ull, 0, 0) && g_profile.times == 2, "before Phoenix's window is known: false");
    g_items = R"([{"plugin":"Alice","id":"profile","label":"Profile","phoenixAction":{"type":"openUserProfile","userId":"100000000000000001"}}])";
    Sleep(600);
    alignas(8) u64 items[3] = {0, 0x10, 0};
    append_a(items, Ctx{intern("cinder-open:0"), 0, 0});
    check(items[2] == 1 && !g_made.empty() && g_made.back().id == "profile" && g_made.back().disabled, "and a plugin's profile entry is greyed out, not dead");
    printf("nav opens (%s): %d checks, %d failed\n", g_build.c_str(), g_checks, g_bad);
    return g_bad != 0;
}
