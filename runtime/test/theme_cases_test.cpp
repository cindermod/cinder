// What ui/themes.cpp makes of theme files, without Phoenix: every case of test/theme_cases.json. The website's preview of a
// theme reads files with a parser of its own, which has to give the same (website/tests/theme.test.mjs uses the same list).
// Built and run by test/theme_cases_test.sh. No folder of themes is read.
#include "ui/themes.cpp"
#include "core/platform.h"
#include <cstdio>
#include <unistd.h>

using nlohmann::json;

void vp_log(const char*, ...) {}
// What themes.cpp takes from the rest of Cinder.
static std::wstring g_dir;
std::wstring native_page_cinder_dir() { return g_dir; }
void native_page_request_redraw() {}
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { return false; }
void plat::start_thread(size_t, std::function<void()>) {}
extern const EmbeddedJs cinder_js_files[] = {{nullptr, nullptr, 0}};   // no themes that come with Cinder
json cinder_setting(const char*, const char*) { return json::array(); }
bool cinder_setting_set(const char*, const char*, const json&) { return true; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
int64_t cinder_field_opt(const char*, int64_t baseline) { return baseline; }
MH_STATUS cinder_enable_hook(void*) { return MH_OK; }
extern "C" {
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
}

static std::string read(const std::string& path) {
    std::ifstream f(path, std::ios::binary);
    if (!f) { printf("%s can't be read\n", path.c_str()); exit(2); }
    return {std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>()};
}

static json give(const json& one, const std::string& root) {
    const std::string text = one.contains("file") ? read(root + "/" + one["file"].get<std::string>()) : one["text"].get<std::string>();
    ThemeInfo info;
    Compiled c;
    if (one["kind"] == "json") load_json(text, info, c); else load_css(text, info, c);
    json out = json::object();
    for (auto [key, value] : {std::pair{"name", &info.name}, {"author", &info.author}, {"description", &info.description}})
        if (!value->empty()) out[key] = *value;
    out["colours"] = info.colours;
    if (!info.notes.empty()) out["notes"] = info.notes;
    for (int b = 0; b < kBases; b++)
        for (const auto& [index, rgba] : c.over[b]) {      // the last one is what stays in Discord's table
            char hex[10];
            snprintf(hex, sizeof hex, "#%08x", rgba);
            out[kBaseNames[b]][g_tokens[(size_t)index]] = hex;
        }
    // dark, midnight and darker are mostly the same
    if (out.contains("dark") && out.contains("midnight") && out.contains("darker") && out["dark"] == out["midnight"] && out["dark"] == out["darker"]) {
        out["all dark"] = out["dark"];
        for (const char* base : {"dark", "midnight", "darker"}) out.erase(base);
    }
    return out;
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    char made[] = "/tmp/cinder-theme-cases-test.XXXXXX";     // nothing here should ask for Cinder's folder; if it does, it is this one
    if (!mkdtemp(made)) return 2;
    g_dir = std::filesystem::path(made).wstring();
    const std::string root = argv[1];
    const json list = json::parse(read(root + "/runtime/test/theme_cases.json"));
    for (const auto& [name, value] : list["tokens"].items()) {
        g_token_idx[name] = (int)g_tokens.size();
        g_tokens.push_back(name);
        g_dark.push_back((uint32_t)strtoul(value.get<std::string>().c_str() + 1, nullptr, 16));
    }
    int failed = 0;
    json all = json::array();
    for (const json& one : list["cases"]) {
        const json now = give(one, root);
        all.push_back(now);
        if (argc > 2 || (one.contains("gives") && one["gives"] == now)) continue;
        failed++;
        printf("FAIL %s\n  now  %s\n  list %s\n", one["what"].get<std::string>().c_str(), now.dump().c_str(), one.value("gives", json()).dump().c_str());
    }
    rmdir(made);
    if (argc > 2) { printf("%s\n", all.dump().c_str()); return 0; }
    printf("%zu cases, %d failed\n", all.size(), failed);
    return failed || all.empty() ? 1 : 0;
}
