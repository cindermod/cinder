// CharacterCounter's display logic with in-memory counter props and a fake renderer.
// No Discord, native detours or account needed. Run test\character_counter_test.cmd from runtime.
#include "plugins/characterCounter/native.cpp"

static int checks = 0, failed = 0;
#define CHECK(v) do { ++checks; if (!(v)) { ++failed; std::fprintf(stderr, "%d: %s\n", __LINE__, #v); } } while (0)

static bool active = true;
static bool have_text = true;
static bool shared_active = true;
static bool allow_render = true;
static uint8_t fake_state, fake_render, fake_text;
static void (*render_failed)() = nullptr;
static SmolStrFilter format_number = nullptr;
static std::string number;

NativePatch::NativePatch(const char*, NativeInstallFn, bool, const char*) {}
void vp_log(const char*, ...) {}
bool cinder_plugin_enabled(const char* name, bool) { return active && !strcmp(name, "CharacterCounter"); }
uint8_t* cinder_exe_base() { return &fake_state; }
int64_t cinder_field(const char*, int64_t fallback) { return fallback; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "char_counter_state")) return &fake_state;
    if (!strcmp(name, "char_counter_render")) return &fake_render;
    if (!strcmp(name, "smolstr_new")) return &fake_text;
    return nullptr;
}
static bool effects = true;
bool cinder_setting_bool(const char*, const char*, bool) { return effects; }
bool cinder_smolstr_filters_ready() { return shared_active; }
bool cinder_smolstr_filter(SmolStrFilter fn) { format_number = fn; return have_text; }
MH_STATUS WINAPI MH_CreateHook(void*, void*, void**) { return MH_OK; }
MH_STATUS cinder_enable_hook(void* target, const char*) {
    return target == &fake_render && !allow_render ? MH_ERROR_NOT_CREATED : MH_OK;
}
void cinder_hooks_when_out(void* target, void (*fn)()) { if (target == &fake_render) render_failed = fn; }

static u64 __fastcall keep_props(ARGS8) { return a1; }
static u64 __fastcall display(ARGS8) {
    number = "host";
    format_number("host", 4, number);
    std::string next;
    CHECK(!format_number("other", 5, next));
    return a1;
}

// A fresh host result for each render. A hidden counter initializes only its kind.
struct Row {
    u64 data[9] = {2};
    u64 address() { return (u64)data; }
    void by_count(u64 n, u64 limit) {
        CHECK(state_hook(address(), n, limit, 0, 0, 0, 0, 0) == address());
    }
    void by_text(const char* s, u64 bytes, u64 limit) {
        CHECK(props_hook(address(), (u64)s, bytes, limit, 0, 0, 0, 0) == address());
    }
    void expect(u64 count, u64 limit) {
        CHECK(data[0] == 1);
        CHECK(data[1] == limit - count);
        CHECK(data[5] == 0xff && data[6] == limit && data[7] == count && data[8] == 0);
        CHECK(render_hook(address(), 0, 0, 0, 0, 0, 0, 0) == address());
        CHECK(number == std::to_string(count) + "/" + std::to_string(limit));
    }
    void expect_hidden() {
        Row untouched;
        CHECK(!memcmp(data, untouched.data, sizeof data));
    }
};

int main() {
    start();
    g_state_orig = g_props_orig = keep_props;
    g_render_orig = display;
    CHECK(format_number != nullptr);
    if (!format_number) return 1;
    for (u64 limit : {2000, 4000, 321}) {
        for (const char* s : {"", "x", "cinder", ""}) {
            Row early, current;
            early.by_count(strlen(s), limit);
            current.by_text(s, strlen(s), limit);
            early.expect(strlen(s), limit);
            current.expect(strlen(s), limit);
        }
        Row empty, emoji, unavailable;
        empty.by_text(nullptr, 0, limit);
        empty.expect(0, limit);
        emoji.by_text("A\xc3\xa9\xf0\x9f\x94\xa5", 7, limit);
        emoji.expect(4, limit);
        unavailable.by_text(nullptr, 1, limit);
        unavailable.expect_hidden();
    }
    // The colour of what it shows, as Vencord's: from 50, 75 and 90 percent on.
    using namespace counter_color;
    const struct { u64 count; int32_t rgb; } steps[] = {{0, kMuted}, {1999, kMuted}, {2000, kYellow}, {2999, kYellow},
        {3000, kOrange}, {3599, kOrange}, {3600, kRed}, {4000, kRed}};
    for (const auto& step : steps) {
        for (bool on : {true, false}) {
            effects = on;
            Row row;
            row.by_count(step.count, 4000);
            row.expect(step.count, 4000);
            CHECK(shown().rgb == (on ? step.rgb : kPlain));
            CHECK(is((const uint8_t*)number.data(), number.size()));
        }
    }
    effects = true;
    CHECK(!is((const uint8_t*)"4000/400", 8) && !is((const uint8_t*)"", 0));
    Row over;   // Phoenix's own state past the limit
    over.data[0] = 1, over.data[6] = 2000, over.data[7] = 2100;
    render_hook(over.address(), 0, 0, 0, 0, 0, 0, 0);
    CHECK(number == "2100/2000" && shown().rgb == kRed);
    Row gone;
    render_hook(gone.address(), 0, 0, 0, 0, 0, 0, 0);
    CHECK(!is((const uint8_t*)"2100/2000", 9));
    Row unknown, absent, excess, invalid;
    invalid.by_count(0, UINT64_MAX);
    invalid.expect_hidden();
    unknown.by_count(0, 0);
    unknown.expect_hidden();
    absent.by_text("a", 1, 0);
    absent.expect_hidden();
    excess.by_count(2001, 2000);
    excess.expect_hidden();
    // Phoenix's own states: only the number stays, without its Nitro icon and upsell.
    for (u64 kind : {0, 1}) {
        for (u64 count : {2001, 4100}) {
            Row nitro;
            nitro.data[0] = kind;
            nitro.data[1] = 4000 - count;
            nitro.data[5] = 2;
            nitro.data[6] = 4000;
            nitro.data[7] = count;
            nitro.data[8] = 1;
            nitro.by_count(count, 4000);
            nitro.expect(count, 4000);
        }
    }
    // Props that aren't as expected, and an unknown state, keep all fields.
    for (u64 kind : {0, 1, 3}) {
        Row native;
        native.data[0] = kind;
        native.data[5] = 3;
        native.data[8] = 81;
        Row prev = native;
        native.by_count(1900, 2000);
        native.by_text("a", 1, 2000);
        CHECK(!memcmp(native.data, prev.data, sizeof native.data));
    }
    active = false;
    Row disabled;
    disabled.by_count(0, 4000);
    disabled.by_text("a", 1, 2000);
    disabled.expect_hidden();
    active = true;
    // The global formatter and the counter renderer can fail independently after registration.
    shared_active = false;
    Row no_format;
    no_format.by_count(0, 4000);
    no_format.by_text("x", 1, 2000);
    no_format.expect_hidden();
    shared_active = true;
    CHECK(render_failed != nullptr);
    if (render_failed) render_failed();
    Row missing;
    missing.by_count(0, 4000);
    missing.by_text("a", 1, 4000);
    missing.expect_hidden();
    allow_render = false;
    start();
    Row partial;
    partial.by_count(0, 4000);
    partial.by_text("a", 1, 4000);
    partial.expect_hidden();
    allow_render = true;
    have_text = false;
    start();
    Row no_text;
    no_text.by_count(0, 4000);
    no_text.by_text("a", 1, 2000);
    no_text.expect_hidden();
    std::printf("CharacterCounter: %d checks, %d failed\n", checks, failed);
    return failed != 0;
}
