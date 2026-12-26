// Where Cinder reads the version of the Phoenix it runs in (core/phoenix_version.h), on each system, and that anything
// else gives no version instead of a guess. On Linux also with a program that really runs from such a folder.
#include <cstdio>
#include "core/phoenix_version.h"
#ifdef __linux__
#include <csignal>
#include <filesystem>
#include <fstream>
#include <functional>
#include <sys/wait.h>
#include "platform/linux/phoenix_folder.h"
#endif

static int g_n = 0, g_bad = 0;
static void check(const char* name, const std::string& got, const std::string& want) {
    g_n++;
    if (got == want) return;
    g_bad++;
    printf("FAIL %s: \"%s\", not \"%s\"\n", name, got.c_str(), want.c_str());
}

#ifdef __linux__
namespace fs = std::filesystem;
static void put(const fs::path& file, const std::string& text) { std::ofstream(file, std::ios::binary | std::ios::trunc) << text; }

// This test's own program as bin/discord-phoenix in dir, with the two files a download of Cinder leaves there.
static std::string size_line(const fs::path& dir) {
    return "4294967295 " + std::to_string(fs::file_size(dir / "bin/discord-phoenix")) + " ./bin/discord-phoenix\n";
}
static void download(const fs::path& dir, const std::string& version) {
    fs::create_directories(dir / "bin");
    fs::copy_file("/proc/self/exe", dir / "bin/discord-phoenix");
    put(dir / ".cinder-phoenix-files", "123 45 ./Discord\n" + size_line(dir) + "dir ./bin\n");
    put(dir / ".cinder-phoenix", version + "\npinned\n");
}

// What the program says that runs from there (it waits for the end of its input), after something happened to its folder.
static std::string running(const fs::path& program, const std::function<void()>& then = [] {}) {
    int in[2], out[2];
    if (pipe(in) || pipe(out)) return "no pipe";
    const pid_t pid = fork();
    if (pid == 0) {
        dup2(in[0], 0);
        dup2(out[1], 1);
        for (int fd : {in[0], in[1], out[0], out[1]}) close(fd);
        execl(program.c_str(), "discord-phoenix", "wait", (char*)nullptr);
        _exit(127);
    }
    close(in[0]);
    close(out[1]);
    char started = 0;
    std::string got = "did not start";
    if (read(out[0], &started, 1) == 1) {
        then();
        got = phoenix_folder_version(("/proc/" + std::to_string(pid) + "/exe").c_str());
    }
    close(in[1]);
    close(out[0]);
    waitpid(pid, nullptr, 0);
    return got;
}

static void folders() {
    std::string name = fs::temp_directory_path() / "cinder-phoenix-version.XXXXXX";
    if (!mkdtemp(name.data())) { check("a folder to work in", "none", ""); return; }
    const fs::path top = fs::canonical(name), app = top / "cinder-phoenix", program = app / "bin/discord-phoenix";
    const fs::path marker = app / ".cinder-phoenix", files = app / ".cinder-phoenix-files";
    download(app, "2.0.102204");
    check("the one Cinder downloaded", running(program), "2.0.102204");
    fs::create_directory_symlink(app, top / "link");
    check("started through a link", running(top / "link/bin/discord-phoenix"), "2.0.102204");
    fs::rename(app, top / "phoenix-2.0.1");
    check("a folder named after an older one", running(top / "phoenix-2.0.1/bin/discord-phoenix"), "2.0.102204");
    fs::rename(top / "phoenix-2.0.1", app);

    // A newer Discord comes while this one runs, as install.sh and linux_discord.py do it.
    const fs::path aside = top / ".cinder-phoenix.cinder-old";
    auto newer = [&](const char* version) { fs::rename(app, aside); download(app, version); };
    check("a newer one is in its place", running(program, [&] { newer("2.0.102300"); }), "2.0.102204");
    check("and that one says its own", running(program), "2.0.102300");
    fs::remove_all(aside);
    check("deleted while it runs", running(program, [&] { fs::remove_all(app); }), "");
    download(app, "2.0.102204");
    check("deleted, with a newer one at its path", running(program, [&] { fs::remove_all(app); download(app, "2.0.102300"); }), "");
    check("deleted, with another program at the path the kernel gives", running(program, [&] {
        const std::string line = size_line(app);
        fs::remove(program);
        fs::copy_file("/proc/self/exe", app / "bin/discord-phoenix (deleted)");
        put(files, line.substr(0, line.size() - 1) + " (deleted)\n");
    }), "");
    fs::remove_all(app);

    // The marker.
    download(app, "2.0.102204");
    for (const std::string& text : {std::string(), std::string("\n"), std::string("2.0.102204"), std::string("2.0.102204\r\npinned\n"),
                                    std::string(" 2.0.102204\n"), std::string("2.0.102204 \"}\n"), std::string("2.0.102204\0\n", 12),
                                    std::string("canary\n2.0.102204\n"), "2.0." + std::string(40, '1') + "\n", "2.0.102204\n" + std::string(5000, 'x')}) {
        put(marker, text);
        check(("a marker with \"" + text.substr(0, 24) + "\"").c_str(), running(program), "");
    }
    put(marker, "2.0.102204\n");
    check("a marker without a channel", running(program), "2.0.102204");
    fs::rename(marker, top / "elsewhere");
    check("no marker", running(program), "");
    fs::create_symlink(top / "elsewhere", marker);
    check("a marker that is a link", running(program), "");
    fs::remove(marker);
    fs::create_symlink(top / "nowhere", marker);
    fs::rename(app, top / "phoenix-2.0.1");
    check("a marker that can't be read, in a folder with a version", running(top / "phoenix-2.0.1/bin/discord-phoenix"), "");
    fs::remove(top / "phoenix-2.0.1/.cinder-phoenix");
    check("the same folder without a marker", running(top / "phoenix-2.0.1/bin/discord-phoenix"), "2.0.1");
    check("Discord deleted its old folder", running(top / "phoenix-2.0.1/bin/discord-phoenix", [&] { fs::remove(top / "phoenix-2.0.1/bin/discord-phoenix"); }), "");
    fs::remove_all(top / "phoenix-2.0.1");
    download(app, "2.0.102204");
    fs::remove(marker);
    fs::create_directory(marker);
    check("a marker that is a folder", running(program), "");
    fs::remove(marker);
    if (mkfifo(marker.c_str(), 0600) == 0) check("a marker that is a pipe", running(program), "");
    fs::remove(marker);

    // The list of the download's files.
    put(marker, "2.0.102204\npinned\n");
    put(files, "1 2 ./bin/discord-phoenix\n");
    check("another Discord was put into the folder", running(program), "");
    put(files, size_line(app).substr(0, size_line(app).size() - 1));
    check("a list that was cut off", running(program), "");
    fs::remove(files);
    check("no list", running(program), "");
    fs::create_directories(app / "mine/bin");
    fs::copy_file(program, app / "mine/bin/discord-phoenix");
    put(files, size_line(app));
    check("the list is back", running(program), "2.0.102204");
    check("somebody's own copy further down", running(app / "mine/bin/discord-phoenix"), "");
    fs::remove_all(top);
}
#endif

int main(int argc, char** argv) {
#ifdef __linux__
    if (argc > 1 && std::string(argv[1]) == "wait") {   // the program in running()
        alarm(60);
        char c = 'r';
        if (write(1, &c, 1) != 1) return 1;
        while (read(0, &c, 1) > 0) {}
        return 0;
    }
    signal(SIGPIPE, SIG_IGN);
    folders();
    check("no such program", phoenix_folder_version("/proc/self/nothing"), "");
#else
    (void)argc, (void)argv;
#endif
    const std::string list = "7 45 ./Discord\n12 462759728 ./bin/discord-phoenix\nlink ./a\tb\n", in = "bin/discord-phoenix";
    check("a marked folder", phoenix_marked_version("2.0.102204\npinned\n", list, in, 462759728), "2.0.102204");
    check("a program of another size", phoenix_marked_version("2.0.102204\npinned\n", list, in, 62759728), "");
    check("another program", phoenix_marked_version("2.0.102204\npinned\n", list, "discord-phoenix", 462759728), "");
    check("a marker without an end", phoenix_marked_version("2.0.10220", list, in, 462759728), "");
    check("no program", phoenix_marked_version("2.0.102204\n", list, "", 462759728), "");
    const char* folder = "/home/you/.config/discord/phoenix-2.0.102170/bin/discord-phoenix";
    check("Windows", phoenix_version("phoenix-2.0.102170", ""), "2.0.102170");
    check("macOS", phoenix_version("mac-2.0.102170", ""), "2.0.102170");
    check("Linux, Discord's own folder", phoenix_version("linux-3c7b1c35f689", folder), "2.0.102170");
    check("Linux, no map", phoenix_version("", folder), "2.0.102170");
    check("Linux, another package", phoenix_version("linux-3c7b1c35f689", "/opt/discord-phoenix/bin/discord-phoenix"), "");
    check("Linux, a hash of digits only", phoenix_version("linux-123456789012", "/usr/bin/discord-phoenix"), "");
    check("the nearest folder counts", phoenix_version("", "/a/phoenix-2.0.1/phoenix-2.0.2/bin/x"), "2.0.2");
    check("the program's own name doesn't", phoenix_version("", "/usr/bin/phoenix-2.0.1"), "");
    check("a build still being copied", phoenix_version("", "/a/phoenix-2.0.1.partial/bin/x"), "");
    check("nothing known", phoenix_version("", ""), "");
    check("no folder", phoenix_version("", "discord-phoenix"), "");
    check("macOS without a version", phoenix_version("mac-unknown", "/Applications/Discord.app/Contents/MacOS/Discord"), "");
    for (const char* bad : {"phoenix-", "phoenix-2.0", "phoenix-2.0.", "phoenix-2..1", "phoenix-.0.1", "phoenix-2.0.1.2",
                            "phoenix-2.0.1 ", "phoenix-2.0.x", "phoenix-2.0.1111111111111111111111111111111111", "2.0.102170"})
        check(bad, phoenix_version(bad, ""), "");
    printf("%d checks, %d failed\n", g_n, g_bad);
    return g_bad ? 1 : 0;
}
