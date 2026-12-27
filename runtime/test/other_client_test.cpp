// core/other_client.h: which settings files of other clients are found, without opening one, and how one is read. Built and run
// by test/other_client_test.sh. A pipe that was opened ends this by the script's time limit.
#include "core/other_client.h"
#include <cstdio>
#include <filesystem>
#include <fstream>

namespace fs = std::filesystem;
static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

constexpr uintmax_t kMax = 4u << 20;

int main() {
    char made[] = "/tmp/cinder-other-client-test.XXXXXX";
    if (!mkdtemp(made)) return 2;
    const fs::path root = made, home = root / "home", config = home / ".config", app = home / ".var/app";
    int clock = 1000;
    auto put = [&](const fs::path& folder, const std::string& text) {
        fs::create_directories(folder / "settings");
        std::ofstream(folder / "settings/settings.json", std::ios::binary) << text;
        const timespec t[2] = {{++clock, 0}, {clock, 0}};
        utimensat(AT_FDCWD, (folder / "settings/settings.json").c_str(), t, 0);
    };
    auto names = [&](const std::string& xdg = "") {
        std::string s;
        for (const auto& f : other_client::find(home.string(), xdg, kMax)) s += f.app + " ";
        return s;
    };
    CHECK(names() == "");
    fs::create_directories(config / "Vencord/settings");
    CHECK(names() == "");       // a folder without the file
    put(config / "Vencord", "{\"plugins\": {}}");
    CHECK(names() == "Vencord ");
    put(config / "vesktop", "{}");
    put(app / "org.equicord.equibop/config/equibop", "{}");
    CHECK(names() == "Equibop Vesktop Vencord ");       // the one changed last first
    put(app / "dev.vencord.Vesktop/config/vesktop", "{}");
    CHECK(other_client::find(home.string(), "", kMax)[0].path == (app / "dev.vencord.Vesktop/config/vesktop/settings/settings.json").string());
    CHECK(names() == "Vesktop Equibop Vesktop Vencord ");
    put(app / "com.discordapp.Discord/config/Vencord", "{}");
    CHECK(names().substr(0, 8) == "Vencord ");

    // $XDG_CONFIG_HOME takes the place of ~/.config, and the Flatpaks stay where they are
    put(root / "conf/equibop", "{}");
    CHECK(names((root / "conf").string()) == "Equibop Vencord Vesktop Equibop ");
    CHECK(names("conf") == names());        // not absolute: not used, as the base directory specification has it
    CHECK(other_client::find("", "", kMax).empty() && other_client::find("home", "", kMax).empty());

    // Links: to a file or a folder elsewhere, the same file twice, one that leads nowhere, one that leads to itself
    fs::remove_all(home);
    put(root / "dotfiles/vencord", "{\"plugins\": {\"A\": {\"enabled\": true}}}");
    fs::create_directories(config / "Vencord/settings");
    fs::create_symlink(root / "dotfiles/vencord/settings/settings.json", config / "Vencord/settings/settings.json");
    CHECK(names() == "Vencord ");
    fs::create_directory_symlink(root / "dotfiles/vencord", config / "vesktop");
    CHECK(names() == "Vencord ");       // one file is offered once
    fs::remove(config / "vesktop");
    fs::create_directories(config / "vesktop/settings");
    fs::create_symlink("nowhere", config / "vesktop/settings/settings.json");
    fs::create_directories(config / "equibop/settings");
    fs::create_symlink("settings.json", config / "equibop/settings/settings.json");
    CHECK(names() == "Vencord ");

    // What is no settings file: a pipe (also behind a link), a device, a folder, an empty or a far too large one
    fs::remove(config / "vesktop/settings/settings.json");
    CHECK(mkfifo((root / "pipe").c_str(), 0600) == 0);
    fs::create_symlink(root / "pipe", config / "vesktop/settings/settings.json");
    fs::remove(config / "equibop/settings/settings.json");
    fs::create_symlink("/dev/zero", config / "equibop/settings/settings.json");
    put(app / "dev.vencord.Vesktop/config/vesktop", "");
    put(app / "org.equicord.equibop/config/equibop", std::string(kMax + 1, ' '));
    fs::create_directories(app / "io.github.equicord.equibop/config/equibop/settings/settings.json");
    CHECK(names() == "Vencord ");

    // find() opens nothing: a file that nobody may read is still found (this can't be tried as root), and none was read
    const fs::path file = root / "dotfiles/vencord/settings/settings.json";
    const timespec old[2] = {{1, 0}, {2, 0}};   // (older than its last change: any read would set the first one)
    utimensat(AT_FDCWD, file.c_str(), old, 0);
    names();
    struct stat st;
    CHECK(!stat(file.c_str(), &st) && st.st_atim.tv_sec == 1);
    fs::permissions(file, fs::perms::none);
    CHECK(names() == "Vencord ");
    std::string text = "before";
    if (geteuid()) CHECK(!other_client::read(file.string(), kMax, text) && text.empty());
    fs::permissions(file, fs::perms::owner_read);

    CHECK(other_client::read((config / "Vencord/settings/settings.json").string(), kMax, text) && text == "{\"plugins\": {\"A\": {\"enabled\": true}}}");
    // It became something else between the look and the click
    CHECK(!other_client::read((root / "pipe").string(), kMax, text) && text.empty());
    CHECK(!other_client::read("/dev/zero", kMax, text) && text.empty());
    CHECK(!other_client::read(config.string(), kMax, text));
    CHECK(!other_client::read((app / "org.equicord.equibop/config/equibop/settings/settings.json").string(), kMax, text) && text.empty());
    CHECK(!other_client::read((root / "nothing").string(), kMax, text));
    put(root / "large", std::string(kMax, 'x'));
    CHECK(other_client::read((root / "large/settings/settings.json").string(), kMax, text) && text.size() == kMax);

    fs::remove_all(root);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
