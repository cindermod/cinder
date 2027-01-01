// AlwaysTrust's native side (plugins/alwaysTrust/native.cpp) on Linux, without Phoenix: which calls of
// Phoenix's two checks it answers.
//   sh test/alwaystrust_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

static int g_trusted_calls = 0;
static bool trusted(void*, const char*, uintptr_t, void*) { g_trusted_calls++; return false; }
struct Text { uint64_t a, b, c, after; };
static void* download(void* out, const char*, uintptr_t) { *(Text*)out = {5, 0x1000, 5, 7}; return out; }

int main() {
    g_plugin = "AlwaysTrust";
    const char* url = "https://example.com/setup.exe";
    void *t1 = site_ret<1>(&trusted), *t2 = site_ret<2>(&trusted), *d1 = site_ret<1>(&download), *d2 = site_ret<2>(&download);
    CHECK(t1 != t2 && d1 != d2 && site_ret<1>(&trusted) == t1);
    std::map<std::string, void*> all = {
        {"masked_link_domain_trusted", (void*)&trusted}, {"masked_link_domain_trusted_ret", t1},
        {"masked_link_download_warning", (void*)&download}, {"masked_link_download_ret", d1}, {"masked_link_download_attachment_ret", d2}};
    start(all);
    auto* t = hooked(&trusted);
    auto* d = hooked(&download);
    CHECK(t && d);
    if (!t || !d) return finish();   // off on this platform

    // The domain: only where a click asks. (older builds: one such place)
    void* none = nullptr;
    CHECK(from_site<1>(t, none, url, uintptr_t(29), none) && g_trusted_calls == 0);
    CHECK(!from_site<2>(t, none, url, uintptr_t(29), none) && g_trusted_calls == 1);   // the dialog's own save, say
    // The file: a click's and the attachment's, each a full None and nothing past its 24 bytes.
    Text out{1, 2, 3, 4};
    void* o = &out;
    CHECK(from_site<1>(d, o, url, uintptr_t(29)) == o && out.a == ~0ull && out.b == 0 && out.c == 0 && out.after == 4);
    out = {1, 2, 3, 4};
    CHECK(from_site<2>(d, o, url, uintptr_t(29)) == o && out.a == ~0ull && out.after == 4);
    CHECK(from_site<3>(d, o, url, uintptr_t(29)) == o && out.a == 5 && out.after == 7);

    // The settings, and off.
    g_settings = {{"domain", false}}, g_gen++;
    CHECK(!from_site<1>(t, none, url, uintptr_t(29), none));
    CHECK(from_site<1>(d, o, url, uintptr_t(29)) == o && out.a == ~0ull);
    g_settings = {{"file", false}}, g_gen++;
    CHECK(from_site<1>(t, none, url, uintptr_t(29), none));
    CHECK(from_site<1>(d, o, url, uintptr_t(29)) == o && out.a == 5);
    g_settings = nlohmann::json::object(), g_enabled = false, g_gen++;
    CHECK(!from_site<1>(t, none, url, uintptr_t(29), none));
    CHECK(from_site<2>(d, o, url, uintptr_t(29)) == o && out.a == 5);
    g_enabled = true, g_gen++;

    // 2.0.101989: a click asks at two places.
    all["masked_link_domain_trusted_ret2"] = t2;
    start(all);
    CHECK(from_site<1>(hooked(&trusted), none, url, uintptr_t(29), none) && from_site<2>(hooked(&trusted), none, url, uintptr_t(29), none));
    // Without the place, that check stays Phoenix's.
    all.erase("masked_link_domain_trusted_ret");
    start(all);
    CHECK(!hooked(&trusted) && hooked(&download) && logged("AlwaysTrust: where a link asks"));
    start({{"masked_link_domain_trusted", (void*)&trusted}, {"masked_link_domain_trusted_ret", t1}, {"masked_link_download_warning", (void*)&download}});
    CHECK(hooked(&trusted) && !hooked(&download) && logged("links keep the warning"));
    return finish();
}
