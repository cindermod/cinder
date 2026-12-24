// A Vencord settings export (Vencord Settings > Backup & Restore > Export Settings) dropped into
// Cinder's folder as import-vencord.json: read once at startup, then renamed. It is shown on Cinder's
// page like one picked there, and imported only from there (js/cinder/vencordImport.js).
#include "core/import_vencord.h"
#include "core/platform.h"
#include <cstdlib>
#include <string>
#include <vector>
#include "core/log.h"

void cinder_import_vencord_file(const std::filesystem::path& dir) {
    const std::filesystem::path path = dir / "import-vencord.json";
    std::error_code ec;
    if (!std::filesystem::exists(path, ec)) return;
    std::string text;
    const uintmax_t size = std::filesystem::file_size(path, ec);
    const char* problem = ec ? "unreadable" : size > kVencordFileMax ? "big" : plat::read_file(path, text) ? "" : "unreadable";
    if (*problem) text.clear();
    const bool shown = cinder_js_preview_vencord(text, true, problem);
    if (*problem || !shown) {
        vp_log("import: import-vencord.json left where it is: %s", *problem ? problem : "Cinder's plugins are off");
        return;
    }
    std::filesystem::rename(path, dir / "import-vencord.read.json", ec);
    vp_log("import: import-vencord.json read, waiting for the user%s", ec ? " (could not be renamed)" : "");
}

#ifdef __linux__
// Where Vencord and Vesktop keep their own settings on this computer: the first start offers to look at them
// (js/cinder/welcome.js). Here is only asked whether a file is there; it is read when the user accepts, and never
// written. Of an app with two (a package and a Flatpak), the one that was changed last.
static std::filesystem::path vencord_settings(const std::string& app) {
    namespace fs = std::filesystem;
    const char* home = getenv("HOME");
    if (!home || !*home) return {};
    const char* xdg = getenv("XDG_CONFIG_HOME");   // (a relative one doesn't count, says the XDG specification)
    const fs::path config = xdg && *xdg == '/' ? fs::path(xdg) : fs::path(home) / ".config", flatpak = fs::path(home) / ".var/app";
    std::vector<fs::path> all;
    if (app == "Vencord") all = {config / "Vencord", flatpak / "com.discordapp.Discord/config/Vencord"};
    else if (app == "Vesktop") all = {config / "vesktop", flatpak / "dev.vencord.Vesktop/config/vesktop"};
    fs::path found;
    fs::file_time_type newest{};
    for (const fs::path& dir : all) {
        const fs::path file = dir / "settings/settings.json";
        std::error_code ec;
        if (!fs::is_regular_file(file, ec) || ec) continue;
        const auto changed = fs::last_write_time(file, ec);
        if (ec || (!found.empty() && changed <= newest)) continue;
        found = file;
        newest = changed;
    }
    return found;
}
// The apps that have one, a line each.
std::string cinder_vencord_apps() {
    std::string out;
    for (const char* app : {"Vencord", "Vesktop"})
        if (!vencord_settings(app).empty()) out += (out.empty() ? "" : "\n") + std::string(app);
    return out;
}
bool cinder_read_vencord_settings(const std::string& app, std::string& text) {
    const std::filesystem::path file = vencord_settings(app);
    std::error_code ec;
    if (file.empty() || std::filesystem::file_size(file, ec) > 32u * 1024 * 1024 || ec || !plat::read_file(file, text)) {
        vp_log("import: the settings of Vencord or Vesktop on this computer could not be read");
        return false;
    }
    return true;
}
#endif
