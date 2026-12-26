// plugins/messageLogger/render.cpp on Linux: the colours a painted line is drawn with
// (render_line_runs, asked by core/inline_icons.cpp's paint_line hook).
// Run from runtime/: sh test/render_lines_test.sh
#include "plugins/messageLogger/render.cpp"

#include <chrono>
#include <cstdlib>
#include <new>
#include <cstdarg>
#include <string>

// ---- what render.cpp calls
static bool g_logger_on = true, g_names = false, g_shiki = false;
static int g_name_calls = 0;
bool cinder_plugin_enabled(const char*, bool) { return g_logger_on; }
bool role_colors_names() { return g_names; }
int32_t role_colors_name(const char* kind, const char* name, size_t n) {
    g_name_calls++;
    std::string k = std::string(kind) + ":" + std::string(name, n);
    return k == "mention:Ada" || k == "typing:Ada" || k == "roleHeader:Admins" ? 0x00ff00 : -1;
}
bool shiki_active() { return g_shiki; }
static bool g_overlay = false;
bool msglog_overlay() { return g_overlay; }
bool shiki_code_color(const float* c, float* out) {
    if (c[0] != 0.25f) return false;
    memcpy(out, c, 16);
    out[0] = 0.75f;
    return true;
}
static void* g_deleted_row = nullptr;   // the App while a deleted message's row is drawn
void* grey_images_painting_all() { return g_deleted_row; }
static bool g_no_theme = false;
uint32_t themes_token(void* app, const char* name, uint32_t fallback) {
    if (g_no_theme || app != g_deleted_row) return fallback;
    const std::string n = name;
    return n == "text-default" ? 0xd3d4daff : n == "text-muted" ? 0x7f828eff : n == "text-link" ? 0x2ba2f0ff : fallback;
}
std::string themes_header_color(uint32_t) { return {}; }
static uint32_t g_theme_red = 0;            // --status-danger of the theme on screen, 0: it can't be read
static void (*g_theme_changed)() = nullptr;
bool themes_colour(const std::string& name, uint32_t* rgba) { *rgba = g_theme_red; return g_theme_red && name == "status-danger"; }
void themes_on_colours(void (*fn)()) { g_theme_changed = fn; }
void native_page_request_redraw() {}
void inline_icons_paint(uint8_t*, uint8_t, void*, void*) {}
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }   // no allocator: no typing text is split here
bool cinder_setting_bool(const char*, const char*, bool def) { return def; }
void* native_alloc(size_t, size_t) { return nullptr; }
bool typing_several_names(std::string_view, typing_runs::Names*) { return false; }
bool cinder_js_after_fault() { return false; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
void* make_prehook_stub(void*, uintptr_t, void**) { return nullptr; }
void vp_log(const char*, ...) {}
void Sleep(DWORD) {}
HANDLE CreateThread(void*, size_t, DWORD (*)(void*), void*, DWORD, DWORD*) { return nullptr; }

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

static int g_big_blocks = 0;   // blocks of memory as large as a copy of a line with thousands of runs
__attribute__((noinline)) void* operator new(size_t n) {
    g_big_blocks += n > 200000;
    if (void* p = malloc(n)) return p;
    throw std::bad_alloc();
}
__attribute__((noinline)) void operator delete(void* p) noexcept { free(p); }
__attribute__((noinline)) void operator delete(void* p, size_t) noexcept { free(p); }

struct Runs {
    std::vector<uint8_t> b;
    size_t n = 0;
    Runs& add(uint32_t len, float h, float s, float l, float a = 1) {
        uint8_t r[kRunSize] = {};
        float c[4] = {h, s, l, a};
        memcpy(r + kRunColor, c, sizeof c);
        memcpy(r + 0x04, c, sizeof c);   // the underline's copy of the colour
        memcpy(r + kRunLen, &len, 4);
        b.insert(b.end(), r, r + kRunSize);
        n++;
        return *this;
    }
};
static const uint8_t* draw(const std::string& t, const Runs& r, float x = 0, float y = 0) {
    const float origin[2] = {x, y};
    return render_line_runs((const uint8_t*)t.data(), t.size(), r.b.data(), r.n, origin, 16);
}
static const float* color(const uint8_t* runs, size_t i, size_t at = kRunColor) { return (const float*)(runs + i * kRunSize + at); }
static bool red(const float* c) { return c[0] == kRedH && c[1] == kRedS && c[2] == kRedL && c[3] == 1.0f; }

int main() {
    using namespace word_mark;
    const Runs plain = Runs().add(5, 0.1f, 0.1f, 0.9f).add(5, 0.6f, 0.9f, 0.7f, 0.5f);

    {   // a deleted message's words
        std::string t = marked("hello", Deleted);
        Runs own = plain;
        const uint8_t* r = draw(t, own);
        check(r && red(color(r, 0)) && red(color(r, 1)), "a deleted word is red in every run");
        check(r && red(color(r, 0, 0x04)), "so is its underline");
        check(own.b == plain.b, "Phoenix's own runs stay as they were");
        g_logger_on = false;
        check(!draw(t, plain), "not with MessageLogger off");
        g_logger_on = true;
        g_overlay = true;
        check(!draw(t, plain), "nor with the red overlay: its row is red instead");
        check(draw(marked("hello", Edited), plain) != nullptr, "an old version is dimmed all the same");
        g_overlay = false;
    }
    {   // the red is the theme's
        std::string t = marked("hello", Deleted);
        g_theme_red = 0xff0000ff;
        g_theme_changed();
        const uint8_t* r = draw(t, plain);
        const float* c = r ? color(r, 0) : nullptr;
        check(c && c[0] == 0 && c[1] == 1 && c[2] == 0.5f && c[3] == 1, "a theme's own red, from the next line on");
        g_theme_red = 0;   // can't be read any more: it stays
        g_theme_changed();
        check((r = draw(t, plain)) && color(r, 0)[1] == 1, "and it stays when the theme can't be read");
        g_red = Red{};
    }
    {   // an old version in the text: dimmed once, however often it is painted
        std::string t = marked("hello", Edited);
        const uint8_t* r = draw(t, plain);
        float once = r ? color(r, 0)[2] : 0;
        r = draw(t, plain);
        check(r && once > 0.71f && once < 0.73f && color(r, 0)[2] == once, "an old version is dimmed to 80%, once");
        check((r = draw(t + " " + marked("x", Deleted), plain)) && red(color(r, 0)), "deleted wins over edited");
    }
    check(!draw("hello world", plain), "plain text keeps its colours");
    {   // the mark alone means nothing: someone else can put the same character in a message
        check(!draw("other" + mark(Deleted), plain), "a word Cinder never marked stays as it is");
        check(!draw(mark(Deleted), plain) && !draw(mark(Deleted) + "x", plain), "nor a mark with no word");
        check(mark(Deleted) != mark(Edited) && mark(Deleted).size() == word_mark::size, "one character each, never the same");
        check(!!draw("say hello" + mark(Deleted) + " now", plain), "a marked word is known anywhere in a line");
        // Phoenix takes markdown out of the text: "**bold<mark>**" is painted as "bold<mark>".
        std::string bold = marked("**bold", Deleted);
        check(!!draw(bold.substr(2), plain), "a bold word is known without its asterisks");
        std::string code = marked("  x = a[1] *", Deleted);
        check(!!draw(code, plain), "a code line that ends in a markdown character");
        std::string longer = marked("internationalisation", Deleted);
        check(!!draw(longer, plain), "a long word");
        std::string cut = marked("h\xc3\xa9h\xc3\xa9h\xc3\xa9h\xc3\xa9", Deleted);
        check(!!draw(cut, plain), "a word whose 8th byte from the end is inside a character");
    }
    {   // two generations: what is still drawn is kept
        marked("keepme", Deleted);
        for (int g = 0; g < 3; g++) {
            for (size_t i = 0; i < Words::kMax; i++) words().add(0x1234567890ull + (uint64_t)g * Words::kMax + i);
            check(!!draw("keepme" + mark(Deleted), plain), "a word still drawn outlives newer ones");
        }
        check(!draw("hello" + mark(Deleted), plain), "one not drawn for long is let go");
    }
    check(!draw("", plain) && !render_line_runs((const uint8_t*)"a", 1, nullptr, 0, nullptr, 0), "no text, no runs");

    {   // names: only asked for while a plugin colours names
        const Runs mention = Runs().add(4, 0.632f, 1.0f, 0.831f);
        const Runs typing = Runs().add(3, 0, 0, 0.94f).add(13, 0, 0, 0.68f);
        const Runs header = Runs().add(6, 0.6f, 0.05f, 0.6f);
        g_name_calls = 0;
        check(!draw("@Ada", mention) && !draw("Ada is typing...", typing) && !draw("Admins", header) && g_name_calls == 0,
              "no plugin colours names: nothing is asked");
        g_names = true;
        const uint8_t* r = draw("@Ada", mention);
        check(r && color(r, 0)[0] > 0.33f && color(r, 0)[0] < 0.34f, "a mention takes the name's colour");
        r = draw("Ada is typing...", typing);
        check(r && color(r, 0)[1] == 1.0f && color(r, 1)[2] == 0.68f, "a typing name does, the rest does not");
        r = draw("Admins", header);
        check(r && color(r, 0)[1] == 1.0f, "a role header does");
        // Discord's own dark theme since 2.0.101989: #a7b2ff.
        r = draw("@Ada", Runs().add(4, 0.6458f, 1.0f, 0.8275f));
        check(r && color(r, 0)[0] > 0.33f && color(r, 0)[0] < 0.34f, "so does one in the newer colour");
        check(!draw("@Ada", Runs().add(4, 0.5924f, 0.8767f, 0.7137f)), "a link that starts with @ keeps its colour");
        mention_color::theme(0xe08a3cff);
        r = draw("@Ada", Runs().add(4, 0.0793f, 0.7257f, 0.5569f));
        check(r && color(r, 0)[0] > 0.33f && color(r, 0)[0] < 0.34f, "and one in the colour of the current theme");
        check(!draw("@Bob", Runs().add(4, 0.0793f, 0.7257f, 0.5569f)) && !draw("Members", header), "a name without a colour changes nothing");
        const Runs tinted = Runs().add(6, 0.6667f, 0.1626f, 0.6020f);   // #8989aa
        const Runs chat = Runs().add(6, 0.6667f, 0.04f, 0.95f);
        check(!draw("Admins", chat, 300, 100) && !draw("\xE2\x80\x94 3", chat, 300, 122) && !draw("Admins", chat, 300, 144),
              "a message that looks like a count teaches no colour");
        check(!draw("Admins", tinted, 300, 100), "whole chat line keeps its color");
        draw("Admins", tinted, 900, 100);
        check(!draw(" \xE2\x80\x94 3", tinted, 948, 100), "the count of a header keeps its grey");
        r = draw("Admins", tinted, 900, 100);
        check(r && color(r, 0)[1] == 1.0f, "a header in a theme's tinted grey is coloured from then on");
        check(!draw("Admins", tinted, 300, 100), "whole chat line keeps its color, once a header was seen");
        check(!draw("Admins", header) && !draw("Admins", Runs().add(6, 0.6429f, 0.0435f, 0.6843f)) && !draw("Admins", Runs().add(6, 0.6458f, 0.0412f, 0.6157f)) &&
              !draw("Admins", Runs().add(6, 0, 0, 0.95f)), "then no muted text, channel or message with a role's name");
        header_color::theme_changed();
        check(!draw("Admins", tinted, 300, 100), "whole chat line keeps its color, after a change of theme");
        g_names = false;
    }
    {   // code blocks
        const Runs code = Runs().add(3, 0.25f, 0.5f, 0.5f).add(3, 0.5f, 0.5f, 0.5f);
        check(!draw("let x", code), "no theme, no change");
        g_shiki = true;
        const uint8_t* r = draw("let x", code);
        check(r && color(r, 0)[0] == 0.75f && color(r, 1)[0] == 0.5f, "a code token takes the theme's colour");
        g_shiki = false;
    }
    {   // every painted line passes here: what an ordinary one costs
        std::string t(120, 'a');
        auto t0 = std::chrono::steady_clock::now();
        size_t hits = 0;
        for (int i = 0; i < 100000; i++) hits += draw(t, plain) != nullptr;
        double ns = std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - t0).count() / 100000;
        Runs many;
        for (int i = 0; i < 4000; i++) many.add(1, 0.1f, 0.1f, 0.9f);
        printf("render_lines_test: an ordinary line takes %.0f ns\n", ns);
        g_big_blocks = 0;
        hits += draw(t, many) != nullptr;
        check(!hits, "an ordinary line is left alone");
        check(!g_big_blocks, "its runs aren't copied when nothing colours text");
        check(draw(marked("hello", Deleted), many) && g_big_blocks, "(a copy of that many is seen here)");
    }
    {   // the rest of a deleted message's row: what has no mark, told by the theme's colours
        auto rgb = [](uint32_t c, float* o) { rgb_to_hsl((int32_t)c, &o[0], &o[1], &o[2]); };
        float text[3], muted[3], link[3], name[3];
        rgb(0xd3d4da, text); rgb(0x7f828e, muted); rgb(0x2ba2f0, link); rgb(0xf0a020, name);
        const Runs row = Runs().add(3, text[0], text[1], text[2]).add(3, link[0], link[1], link[2], 0.5f)
                               .add(3, muted[0], muted[1], muted[2]).add(3, name[0], name[1], name[2]);
        check(!draw("one two sixth", row), "a line of a message that is there keeps its colours");
        int app = 0;
        g_deleted_row = &app;
        const uint8_t* r = draw("one two sixth", row);
        check(r && red(color(r, 0)) && red(color(r, 2)), "a deleted row: text and time are red without a mark");
        check(r && color(r, 1)[0] == 0 && color(r, 1)[2] < 0.5f && color(r, 1)[3] == 0.5f, "... its links dark red, as faint as they were");
        check(r && !memcmp(color(r, 1), color(r, 1, 0x04), 16), "... with their underline");
        check(r && !memcmp(color(r, 3), name, sizeof name), "... the author's name as it was");
        g_overlay = true;
        check(!draw("one two sixth", row), "not with the red overlay: the text keeps its colours");
        g_overlay = false;
        g_no_theme = true;
        check(!draw("one two sixth", row), "nor where the theme can't be read");
        g_no_theme = false;
        g_deleted_row = nullptr;
    }

    printf("render_lines_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
