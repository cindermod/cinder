// platform/linux/chat_page.cpp: which panes get a plugin's page, when plugins are asked, and which panes are drawn again.
// Build and run test/chat_page_test.sh from runtime/.
#include <cstdio>
#include <cstring>
#include <map>
#include <vector>
#include "platform/linux/chat_page.cpp"

static bool g_have = true, g_have_forum = false, g_type_target = true, g_ready_pages = true, g_fault = false;
static uint8_t g_byte;
static void *g_detour = nullptr, *g_typed = nullptr, *g_forum_detour = nullptr;
static int64_t g_field = 0x100, g_forum_field = 0x140;
static int g_dropped = 0;
static uint64_t g_box = 0;   // the message box Phoenix would type into, 0: none
static void drop_handle(void*) { g_dropped++; }
static int g_logs = 0, g_redraws = 0, g_covered = 0, g_stale = 0;
static std::string g_asked, g_drawn;
static std::vector<std::string> g_closed;
static std::map<std::string, std::shared_ptr<const nlohmann::json>> g_slots;
static std::map<std::string, std::string> g_pages;   // what a plugin answers for a channel, as soon as it is asked

void vp_log(const char*, ...) { g_logs++; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "composer_type_target")) return g_type_target ? &g_byte : nullptr;
    if (!strcmp(name, "composer_handle_drop")) return (uint8_t*)&drop_handle;
    if (!strcmp(name, "forum_page")) return g_have_forum ? &g_byte : nullptr;
    return g_have && !strcmp(name, "chat_body") ? &g_byte : nullptr;
}
int64_t cinder_field_opt(const char* name, int64_t absent) { return !strcmp(name, "chat_composer") ? g_field : !strcmp(name, "forum_channel") ? g_forum_field : absent; }
bool native_page_ready() { return g_ready_pages; }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { auto it = g_slots.find(name); return it == g_slots.end() ? nullptr : it->second; }
void ui_inject_add_press(uint8_t*, uint64_t) {}
void ui_inject_pane_covered(const void*, void*, void*) { g_covered++; }
void modal_redraw_chat() { g_redraws++; }
void native_tree_set_window(const std::string*) {}
void native_tree_set_context(void*, void*) {}
void native_tree_area_closed(const std::string& key) { g_closed.push_back(key); }
bool native_tree_area_stale(const std::string&) { return g_stale > 0 && g_stale--; }
bool native_tree_build_area(const std::string&, const nlohmann::json& page, void* out, bool as_div, void*, void*, void (*)(uint8_t*, uint64_t)) {
    if (g_fault) return false;
    *(int*)out = as_div ? 3 : 2;
    g_drawn = page["s"];
    return true;
}
static void slot(const std::string& channel, const char* s) {
    if (s) g_slots["chat:" + channel] = std::make_shared<const nlohmann::json>(nlohmann::json{{"s", s}});
    else g_slots.erase("chat:" + channel);
}
void cinder_js_chat_channels(const std::string& ids) {
    g_asked += "[" + ids + "]";
    for (const auto& [c, s] : g_pages)
        if (("," + ids + ",").find("," + c + ",") != std::string::npos) slot(c, s.c_str());
}
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}

static int g_chats = 0;
static void* phoenix_body(void* out, void*, void*, void*) { g_chats++; *(int*)out = 1; return out; }
static void* phoenix_target(uint8_t* out, void*, void*, void*) {
    memcpy(out, &g_box, 8);
    out[0x21] = g_box ? 0 : 2;
    return out;
}
static void* phoenix_forum(void* out, void*, void*, void*) { *(int*)out = 4; return out; }
bool cinder_hook(const char* name, void* detour, void** original) {
    if (!strcmp(name, "forum_page")) { g_forum_detour = detour; *original = (void*)&phoenix_forum; return true; }
    const bool body = !strcmp(name, "chat_body");
    (body ? g_detour : g_typed) = detour;
    *original = body ? (void*)&phoenix_body : (void*)&phoenix_target;
    return true;
}

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

int main() {
    check("before the hooks are in nothing speaks against pages", chat_page_may());
    g_have = false;
    chat_page_install();
    check("not on this build: said in the log, nothing hooked, the feature is off", g_logs == 1 && !g_detour && !chat_page_on() && !chat_page_may());
    g_have = true;
    g_ready_pages = false;
    chat_page_install();
    check("no elements on this build: the same", g_logs == 2 && !g_detour && !chat_page_on());
    g_ready_pages = true;
    g_type_target = false;
    chat_page_install();
    check("typed text can't be kept from a covered message box: no pages", g_logs == 3 && !g_detour && !chat_page_on());
    g_type_target = true;
    for (int64_t bad : {0x0, 0x104, 0x20000}) {
        g_field = bad;
        chat_page_install();
        check("nobody knows where a pane has its message box: the same", !g_detour && !chat_page_on());
    }
    g_field = 0x100;
    g_logs = 0;
    chat_page_install();
    check("hooked, but for the forums, which aren't found: the log says so", g_detour && g_typed && chat_page_on() && chat_page_may() && !g_forum_detour && !chat_page_may_forums() && g_logs == 1);
    g_have_forum = true;
    g_forum_field = 0x144;
    chat_page_install();
    check("nobody knows where a forum has its channel: the same", chat_page_on() && !g_forum_detour && !chat_page_may_forums() && g_logs == 2);
    g_forum_field = 0x140;
    chat_page_install();
    check("forums, too", g_forum_detour && chat_page_on() && chat_page_may_forums() && g_logs == 2);

    // draw(view, channel): 1 Discord's chat, 2 a page
    auto draw = [](uint64_t view, uint64_t channel) {
        alignas(8) uint8_t pane[0x108] = {};
        pane[0] = channel != 0;
        memcpy(pane + 8, &channel, 8);
        const uint64_t box = view + 5000;   // each pane has its own message box
        memcpy(pane + 0x100, &box, 8);
        uint64_t cx[2] = {1, view};
        int out = 0;
        void* r = ((ChatBody)g_detour)(&out, pane, nullptr, cx);
        return r == &out ? out : 0;
    };
    // forum(view, channel): 4 Discord's own page of a forum, 3 a plugin's
    auto forum = [](uint64_t view, uint64_t channel) {
        alignas(8) uint8_t page[0x148] = {};
        memcpy(page + 0x140, &channel, 8);
        uint64_t cx[2] = {1, view};
        int out = 0;
        void* r = ((ForumPage)g_forum_detour)(&out, page, nullptr, cx);
        return r == &out ? out : 0;
    };
    // typed(view): whether text typed without the focus gets into that pane's message box
    auto typed = [](uint64_t view) {
        g_box = view ? view + 5000 : 0;
        alignas(8) uint8_t out[0x28] = {};
        const int before = g_dropped;
        void* r = ((void* (*)(uint8_t*, void*, void*, void*))g_typed)(out, nullptr, nullptr, nullptr);
        if (r != out) return false;
        return out[0x21] != 2 && g_dropped == before;
    };
    static std::vector<uint64_t> notified;
    auto frame = [] { notified.clear(); chat_page_frame([](void*, uint64_t view) { notified.push_back(view); }, nullptr); return notified; };
    auto scrolled = [] { notified.clear(); return chat_page_scrolled([](void*, uint64_t view) { notified.push_back(view); }, nullptr); };
    using Views = std::vector<uint64_t>;

    g_pages["20"] = "hidden";
    check("no plugin has pages: Discord's chat, and nobody is asked", draw(7, 20) == 1 && g_asked.empty());
    chat_page_want(true);
    check("one has now: the panes that are there are drawn again", g_redraws == 1 && frame() == Views{7});
    check("the page is in the very frame that asks for it", draw(7, 20) == 2 && g_asked == "[20]" && g_drawn == "hidden" && g_chats == 1);
    check("what else Cinder reads of a pane is read of this one", g_covered == 1);
    check("nothing changed: no pane is drawn again", frame().empty());
    check("nothing is typed into the covered message box, and its handle is given back", !typed(7) && g_dropped == 1);
    check("... but into another one, and with none nothing is given back", typed(8) && !typed(0) && g_dropped == 1);
    g_asked.clear();
    check("drawn again: nobody is asked twice", draw(7, 20) == 2 && g_asked.empty());
    slot("20", "hidden, two are connected");
    check("the page changed: its pane is drawn again, with the new one", frame() == Views{7} && draw(7, 20) == 2 && g_drawn == "hidden, two are connected" && frame().empty());

    check("an ordinary channel", draw(7, 10) == 1 && g_asked == "[10]" && g_closed == std::vector<std::string>{"chat:7:20"});
    check("... and its message box takes what is typed", typed(7));
    g_asked.clear();
    check("... drawn again: nobody is asked", draw(7, 10) == 1 && g_asked.empty() && frame().empty());
    slot("10", "hidden now");
    check("a channel gets a page while it is open", frame() == Views{7} && draw(7, 10) == 2);
    slot("10", nullptr);
    check("... and is a chat again once it has none", frame() == Views{7} && draw(7, 10) == 1 && frame().empty());

    g_asked.clear();
    check("two panes: a thread beside the page of its channel", draw(7, 20) == 2 && draw(8, 30) == 1 && g_asked == "[20][30,20]");
    check("... the thread's message box takes what is typed, the covered one doesn't", typed(8) && !typed(7));
    slot("20", "hidden, again");
    check("only the pane with the page is drawn again", frame() == Views{7} && draw(7, 20) == 2 && frame().empty());
    g_asked.clear();
    check("both show the same channel", draw(8, 20) == 2 && g_asked == "[20]");
    check("a pane without a channel", draw(8, 0) == 1 && draw(9, 0) == 1);

    g_asked.clear();
    slot("40", "hidden forum");
    const int covered = g_covered;
    check("a forum", forum(12, 40) == 3 && g_drawn == "hidden forum" && g_asked == "[40,20]" && forum(12, 41) == 4);
    check("... has no message box that a page would cover", forum(12, 40) == 3 && g_covered == covered && !typed(7) && typed(12));
    draw(7, 20);
    slot("40", nullptr);
    check("... and has its posts again once it has no page", frame() == Views{12} && forum(12, 40) == 4 && frame().empty());

    draw(7, 20);
    g_stale = 1;
    check("the scrollbar of a page is out of date: its pane is drawn again, once", scrolled() && notified == Views{7} && !scrolled());
    draw(7, 10);
    g_stale = 1;
    check("no page is shown: its scrollbars aren't looked at", !scrolled() && !scrolled() && g_stale == 1);
    g_stale = 0;

    draw(7, 20);
    chat_page_want(false);
    check("no plugin has pages any more: the chat comes back", frame() == Views{7} && draw(7, 20) == 1 && frame().empty() && typed(7));
    g_asked.clear();
    chat_page_want(true);
    frame();
    check("... and the page, when one has them again", draw(7, 20) == 2 && g_asked == "[20,40]");

    // More panes than there are places: the oldest is forgotten, and is asked about again when it is drawn.
    for (uint64_t v = 100; v < 108; v++) draw(v, v + 1000);
    g_asked.clear();
    check("more panes than places", draw(7, 20) == 2 && g_asked == "[20,1107,1106,1105,1104,1103,1102,1101]");

    g_fault = true;
    g_logs = 0;
    check("a page that can't be built: Discord's chat, the log and the feature say so", draw(7, 20) == 1 && g_logs == 1 && cinder_features::states()["slot.chat"].state == "missing" && !chat_page_on() && !chat_page_may() && !chat_page_may_forums());
    g_fault = false;
    check("... and it isn't tried again, in a forum neither", draw(7, 20) == 1 && forum(12, 20) == 4 && frame().empty());
    printf("%s\n", g_bad ? "chat_page: FAILED" : "chat_page: all pass");
    return g_bad != 0;
}
