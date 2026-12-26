// A deleted message from the gateway to the screen and back into the message box: MessageLogger's marks (logger.cpp), the
// colours it is painted with (render.cpp), and what is sent when somebody copies a piece of it. In between is a small model
// of Discord, which keeps only the first of several invisible characters in a message's text.
// Deletes and writes nothing. Run: test\deleted_text_test.cmd, or sh test/deleted_text_test.sh
#include "plugins/messageLogger/render.cpp"
#include "plugins/messageLogger/logger.h"
#include "core/plugins.h"

#include <string>
#include <string_view>
#include <vector>
using json = nlohmann::json;

// ---- what render.cpp and logger.cpp call
static bool g_edits_in_content = false;
bool cinder_plugin_enabled(const char*, bool) { return true; }
bool cinder_setting_bool(const char*, const char* key, bool def) { return !strcmp(key, "editsInContent") ? g_edits_in_content : def; }
json cinder_setting(const char*, const char*) { return nullptr; }
unsigned cinder_settings_generation() { return 1; }
json cinder_setting_raw(const char*, const char*) { return nullptr; }
NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool all) : plugin(p), name(n), fn(f), portable(all) {}
bool role_colors_names() { return false; }
int32_t role_colors_name(const char*, const char*, size_t) { return -1; }
bool shiki_active() { return false; }
bool shiki_code_color(const float*, float*) { return false; }
std::string themes_header_color(uint32_t) { return {}; }
bool themes_colour(const std::string&, uint32_t*) { return false; }
void themes_on_colours(void (*)()) {}
void native_page_request_redraw() {}
void inline_icons_paint(uint8_t*, uint8_t, void*, void*) {}
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
void* native_alloc(size_t, size_t) { return nullptr; }
bool typing_several_names(std::string_view, typing_runs::Names*) { return false; }
void* make_prehook_stub(void*, uintptr_t, void**) { return nullptr; }
bool cinder_js_after_fault() { return false; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
void vp_log(const char*, ...) {}
#ifndef _WIN32
void Sleep(DWORD) {}
CinderFaultGuard::CinderFaultGuard() {}   // (render.cpp's SEH_TRY needs them; the real ones are in platform/linux/win32.cpp)
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
HANDLE CreateThread(void*, size_t, DWORD (*)(void*), void*, DWORD, DWORD*) { return nullptr; }
#endif

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const std::string& what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what.c_str()); }
}

// ---- the model of Discord
static std::vector<std::string> characters(const std::string& s) {
    std::vector<std::string> out;
    for (char c : s) if ((c & 0xC0) == 0x80 && !out.empty()) out.back() += c; else out.push_back({c});
    return out;
}
static bool selector(const std::string& c) { return c >= "\xf3\xa0\x84\x80" && c <= "\xf3\xa0\x87\xaf"; }
static bool invisible(const std::string& c) {
    return selector(c) || c == "\xe2\x80\x8b" || c == "\xe2\x80\x8c" || c == "\xe2\x80\x8d" || c == "\xef\xb8\x8e" || c == "\xef\xb8\x8f";
}
static std::string shown(const std::string& content) {
    std::string out;
    bool last = false, escaped = false;
    for (const std::string& c : characters(content)) {
        if (c == "\\" && !escaped) { escaped = true; continue; }
        const bool text = escaped;   // the sign after a backslash
        escaped = false;
        if (!text && (c == "*" || c == "`" || c == "~")) continue;   // markdown
        const bool now = invisible(c);
        if (!now || !last) out += c;
        last = now;
    }
    return out;
}
static std::vector<std::string> words(const std::string& text) {
    std::vector<std::string> out(1);
    for (char c : text) if (c == ' ' || c == '\n') out.emplace_back(); else out.back() += c;
    std::erase(out, "");
    return out;
}
// The same when what is between two styles is painted by itself. (A _ stays: MessageLogger doesn't look at it inside a word.)
static std::vector<std::string> parts(const std::string& content) {
    std::vector<std::string> out(1);
    for (size_t i = 0; i < content.size(); i++)
        if (content[i] == '\\' && i + 1 < content.size()) out.back() += content[++i];   // escaped: text
        else if (strchr(" \n*`~|", content[i])) out.emplace_back();
        else out.back() += content[i];
    std::erase(out, "");
    return out;
}
static std::string mark_of(const std::string& content) {
    for (const std::string& c : characters(content)) if (selector(c)) return c;
    return "";
}
// Paints a line of text through the hook of WrappedLine::paint, and gives back its first colour.
struct Color { float h, s, l, a; };
constexpr Color kWhite{0.6f, 0.1f, 0.9f, 1.0f};
static Color painted(const std::string& text) {
    uint8_t run[kRunSize] = {}, line[kLineSize] = {};
    const uint32_t len = (uint32_t)text.size();
    memcpy(run + kRunLen, &len, sizeof len);
    memcpy(run + kRunColor, &kWhite, sizeof kWhite);
    *(uint8_t**)(line + kLineRuns) = run;
    *(size_t*)(line + kLineRunsLen) = 1;
    line[kLineText] = 24;   // SmolStr: &'static str
    *(const char**)(line + kLineText + 8) = text.data();
    *(size_t*)(line + kLineText + 16) = text.size();
    on_text_paint_inner(1, (uintptr_t)line, 0);
    Color c;
    memcpy(&c, run + kRunColor, sizeof c);
    return c;
}
static bool red(const Color& c) { return c.h == kRedH && c.s == kRedS && c.l == kRedL; }
static bool white(const Color& c) { return !memcmp(&c, &kWhite, sizeof c); }

// ---- the gateway
static json feed(const char* t, const json& d) {
    const std::string frame = json({{"t", t}, {"op", 0}, {"d", d}}).dump();
    return json::parse(msglog_on_event(t, (const uint8_t*)frame.data(), frame.size()), nullptr, false);
}
static json message(const std::string& id, const std::string& content) {
    return {{"id", id}, {"channel_id", "900"}, {"content", content}, {"author", {{"id", "45"}, {"username", "u"}}}};
}
static int g_id = 1000;
static std::string deleted(const std::string& content) {
    const std::string id = std::to_string(g_id++);
    feed("MESSAGE_CREATE", message(id, content));
    json f = feed("MESSAGE_DELETE", {{"id", id}, {"channel_id", "900"}});
    return f.is_object() ? f["d"]["content"].get<std::string>() : "<nothing>";
}
// ---- the message box
static std::string sent(const std::string& method, const std::string& path, const json& body) {
    const std::string out = msglog_guard_outgoing(method, path, body.dump());
    const json j = out.empty() ? body : json::parse(out, nullptr, false);
    return !j.is_object() ? "<broken>" : j.contains("message") ? j["message"]["content"].get<std::string>() : j["content"].get<std::string>();
}
static std::string post(const std::string& text) { return sent("POST", "/channels/900/messages", {{"content", text}}); }
static bool sent_as(const std::string& text, const std::string& want) {
    return post(text) == want && sent("PATCH", "/channels/900/messages/77", {{"content", text}}) == want &&
           sent("POST", "/channels/900/threads", {{"name", "t"}, {"message", {{"content", text}}}}) == want;
}

int main() {
    msglog_set_styled(true);
    const std::string zwnj = "\xe2\x80\x8c";
    const std::string kudzu = "\xe8\x91\x9b", kanji = "\xe6\xbc\xa2\xe5\xad\x97", book = "\xe6\x9c\xac";
    const std::string persian = "\xd9\x85\xdb\x8c" + zwnj + "\xd8\xae\xd9\x88\xd8\xa7\xd9\x87\xd9\x85";   // written with a U+200C
    const std::string plain[] = {"alpha beta gamma", "x", "**bold** and ~~gone~~ `code here`", "one\ntwo three",
                                 "caf\xc3\xa9 internationalisation", kanji + " " + book, persian + " ok"};
    check(sent_as("a\U000E0123", "a\U000E0123"), "nothing was marked yet: nothing is taken out");

    std::string mark;   // what one word of a deleted message has at its end
    for (const std::string& text : plain) {
        const std::string content = deleted(text), seen = shown(content), clean = shown(text);
        for (const std::string& w : words(seen)) check(red(painted(w)), "deleted, painted word by word: '" + w + "' is red");
        check(red(painted(words(seen)[0] + " and more")), "a deleted word in a longer line: " + text);
        for (const std::string& w : words(clean)) check(white(painted(w)), "the same word of another message keeps its colour: " + w);

        // Every piece somebody could copy, by itself and in the middle of a text of their own.
        const std::vector<std::string> cs = characters(seen), typed = characters(clean);
        std::vector<bool> ours;   // characters Discord shows that were not in the message
        for (size_t i = 0, k = 0; i < cs.size(); i++) ours.push_back(k >= typed.size() || cs[i] != typed[k] ? true : (k++, false));
        size_t bad = 0, whole = 0;
        for (size_t from = 0; from < cs.size(); from++) {
            std::string piece, want;
            for (size_t to = from; to < cs.size(); to++) {
                piece += cs[to];
                if (!ours[to]) want += cs[to];
                bad += post(piece) != want || post("so " + piece + "! ok") != "so " + want + "! ok";
                whole++;
            }
        }
        check(whole && !bad, "copied pieces are sent clean: " + text + " (" + std::to_string(bad) + " of " + std::to_string(whole) + " are not)");
        check(sent_as(seen, clean), "sent, edited in and posted without a mark: " + text);
        size_t mine = 0, theirs = 0;
        for (const std::string& c : characters(content)) mine += c == zwnj;
        for (const std::string& c : characters(text)) theirs += c == zwnj;
        check(mine == theirs, "no U+200C is added to a message: " + text);
    }
    // A style that ends inside a word: painted as one word without its markdown, or each part by itself.
    for (const std::string& text : std::vector<std::string>{"**no**!", "**Note**:", "*well*,", "~~a~~b", "||that||.", "a**b**c", "(*x*)", "**`run`**!", "`run`:", "`run it`:",
                                    "`a`b", "x`a`", "__so__,", "a\\*b", "2*3*4", "snake_case!", "a|b", "\\*sighs\\*", "**5\\***", "a\\\\*", kanji + "**" + book + "**!", "**one two**!"}) {
        const std::string content = deleted(text);
        for (const std::string& w : words(shown(content))) check(red(painted(w)), "a style inside a word: '" + w + "' of " + text);
        for (const std::string& w : parts(content)) check(red(painted(w)) || w == "(", "each part by itself: '" + w + "' of " + text);
        check(sent_as(shown(content), shown(text)), "and copied: " + text);
    }
    for (const std::string& text : std::vector<std::string>{"(*(x)*)", "\"~~(x)~~\"", "a\\**b", "snake_case_name", "[*(a)*]", "https://a.example/*b*c", "<@1>*!*", "\\*sighs\\*", "5\\*", "a\\~", "**5\\***"}) {
        std::string content = deleted(text);   // no mark where it could change what the markdown means
        for (const char* gone : {"(", "\"", "[", "\\", "snake", "case", "/", "b"})
            for (const char* md : {"*", "~", "_"}) check(content.find(gone + mark_of(content) + md) == std::string::npos || mark_of(content).empty(), "no mark between " + std::string(gone) + " and " + md + ": " + text);
    }
    for (const std::string& c : characters(shown(deleted("mark")))) if (selector(c)) mark = c;
    check(!mark.empty(), "one selector marks a word");
    if (mark.empty()) mark = "\U000E0100";
    std::string other;   // neither of the two marks of this run: they are picked at random
    for (const char* c : {"\U000E0150", "\U000E0151", "\U000E0152"})
        if (c != mark && c != word_mark::mark(word_mark::Deleted) && c != word_mark::mark(word_mark::Edited)) other = c;

    // ---- what other people write
    check(sent_as(persian, persian) && sent_as("\xf0\x9f\x91\xa8\xe2\x80\x8d\xf0\x9f\x91\xa9", "\xf0\x9f\x91\xa8\xe2\x80\x8d\xf0\x9f\x91\xa9"),
          "a U+200C or U+200D somebody wrote stays");
    check(sent_as(kudzu + mark, kudzu + mark), "a form of a Han character stays, even with our selector");
    check(sent_as(kudzu + other + book + other, kudzu + other + book + other), "and with another one");
    check(sent_as("a" + mark + other + " b", "a" + mark + other + " b") && sent_as("a" + other + mark, "a" + other + mark), "several in a row, one of them not ours: stays");
    check(sent_as("a" + other + " b", "a" + other + " b"), "one that isn't ours stays");
    check(sent_as("a" + mark + mark + "b", "ab"), "two of ours, the text between them deleted: gone");
    check(sent_as(mark, "") && sent_as(mark + "\n" + mark, "\n"), "marks without a word: gone");
    check(white(painted("nobody" + mark)), "somebody else's text with our selector isn't coloured");
    const std::string longer = deleted("see " + kudzu + other + " now");
    check(sent_as(shown(longer), "see " + kudzu + other + " now"), "a form of a character in a deleted message stays when it is copied");

    // ---- the rest of what is sent stays byte for byte
    const std::string front = R"J({"nonce":"100000000000000001","z":100000000000000001234,"a":1.0,"b":1e3,"c":"\u00e9\/\ud83d\ude00\n","content":"see beta)J",
                      back = R"J( \"now\"","tts":false , "a":2,"flags":0})J";
    for (const char* path : {"/channels/900/messages", "/channels/900/threads"})
        check(msglog_guard_outgoing("POST", path, front + mark + back) == front + back, std::string("only the mark goes, nothing else changes: ") + path);
    check(msglog_guard_outgoing("POST", "/channels/900/messages", front + back).empty(), "nothing to take out: the body goes as Discord made it");
    check(msglog_guard_outgoing("POST", "/channels/900/messages", "{\"content\": not json \xff").empty(), "one that isn't JSON too");
    check(msglog_guard_outgoing("POST", "/channels/900/messages", "{\"content\":\"a" + mark + "\xff").compare("{\"content\":\"a\xff") == 0, "and it still loses a mark");

    // ---- an old version written above the text (the editsInContent setting)
    feed("READY", {{"user", {{"id", "1"}}}, {"guilds", json::array()}});
    g_edits_in_content = true;
    feed("MESSAGE_CREATE", message("50", "old words"));
    json edited = message("50", "new words");
    edited["edited_timestamp"] = "2026-12-14T02:00:00Z";
    const json f = feed("MESSAGE_UPDATE", edited);
    const std::string both = f.is_object() ? shown(f["d"]["content"].get<std::string>()) : "";
    const auto w = words(both);
    check(w.size() == 5 && painted(w[0]).l < 0.8f && painted(w[2]).l < 0.8f && white(painted(w[3])), "an old version is dimmed, the text under it isn't");
    check(w.size() == 5 && sent_as(w[0], "old") && sent_as("x " + w[2], "x (edited)"), "a word of an old version is sent clean");

    printf("deleted_text_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
