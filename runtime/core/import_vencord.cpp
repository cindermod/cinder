// Imports a Vencord settings backup (Vencord Settings > Backup & Restore > Export Settings):
// every Cinder plugin with the same name gets Vencord's enabled state and the option values
// whose type matches. Drop the file at %LOCALAPPDATA%\Cinder\import-vencord.json; Cinder imports
// it at startup and renames it to import-vencord.imported.json.
#include "core/platform.h"
#include <fstream>
#include <sstream>
#include <string>
#include "core/plugins.h"
#include "core/settings.h"
extern void vp_log(const char* fmt, ...);
using json = nlohmann::json;

namespace {
bool fits(const PluginOption& o, const json& v) {
    switch (o.type) {
    case OptionType::Boolean: return v.is_boolean();
    case OptionType::Number: return v.is_number();
    case OptionType::String: return v.is_string();
    case OptionType::Select:
        for (const SelectChoice& c : o.choices) if (c.value == v) return true;
        return false;
    }
    return false;
}
}  // namespace

// Returns the number of plugins imported, -1 if the file is not a Vencord backup.
int cinder_import_vencord(const std::string& text) {
    json d = json::parse(text, nullptr, false);
    const json* plugins = nullptr;
    if (d.is_object() && d.contains("settings") && d["settings"].is_object() && d["settings"].contains("plugins")) plugins = &d["settings"]["plugins"];
    else if (d.is_object() && d.contains("plugins")) plugins = &d["plugins"];
    if (!plugins || !plugins->is_object()) return -1;
    int n = 0, values = 0;
    for (const PluginDef& p : cinder_plugins()) {
        auto it = plugins->find(p.name);
        if (it == plugins->end() || !it->is_object()) continue;
        const json& vp = *it;
        if (vp.contains("enabled") && vp["enabled"].is_boolean()) cinder_setting_set(p.name, "enabled", vp["enabled"]);
        for (const PluginOption& o : p.options) {
            auto v = vp.find(o.key);
            if (v != vp.end() && fits(o, *v)) { cinder_setting_set(p.name, o.key, *v); values++; }
        }
        n++;
    }
    vp_log("import: Vencord settings applied to %d plugin(s), %d option value(s)", n, values);
    return n;
}

void cinder_import_vencord_file(const std::filesystem::path& dir) {
    std::filesystem::path path = dir / "import-vencord.json";
    std::ifstream f(path, std::ios::binary);
    if (!f) return;
    std::stringstream ss;
    ss << f.rdbuf();
    f.close();
    if (cinder_import_vencord(ss.str()) < 0) vp_log("import: import-vencord.json is not a Vencord settings backup");
    std::error_code ec;
    std::filesystem::rename(path, dir / "import-vencord.imported.json", ec);
}
