#include "core/picked_file.h"
#undef NDEBUG
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <sys/stat.h>
#include <unistd.h>

void vp_log(const char*, ...) {}

int main() {
    char dir[] = "/tmp/cinder-modes-XXXXXX";
    assert(mkdtemp(dir));
    setenv("XDG_DATA_HOME", dir, 1);
    unsetenv("CINDER_DATA_DIR");
    umask(0);
    auto root = std::filesystem::path(dir) / "cinder";
    assert(plat::data_dir() == root);
    struct stat st{};
    assert(!stat(root.c_str(), &st) && (st.st_mode & 0777) == 0700);
    auto file = root / "settings.json";
    assert(plat::write_file_atomic(file, "old"));
    assert(!chmod(file.c_str(), 0644));
    assert(plat::write_file_atomic(file, "new"));
    assert(!stat(file.c_str(), &st) && (st.st_mode & 0777) == 0600);
    // a new folder of the user's choice, however it is written: private from the start
    umask(022);
    for (const char* end : {"", "/", "//", "/.", "/./"}) {
        const auto own = std::filesystem::path(dir) / ("own" + std::to_string(std::string(end).size()) + (std::string(end).ends_with('.') ? "dot" : "")) / "cinder";
        setenv("CINDER_DATA_DIR", (own.native() + end).c_str(), 1);
        assert(plat::data_dir() == own);
        assert(!stat(own.c_str(), &st) && (st.st_mode & 0777) == 0700);
        assert(plat::data_dir() == own);
    }
    unsetenv("CINDER_DATA_DIR");
    umask(0);
    std::string text;
    assert(plat::read_file(file, text) && text == "new");

    // one that can't be read to its end is no short file, and what is no file can't be read
    assert(!plat::read_file(dir, text) && !plat::read_file("/proc/self/mem", text) && !plat::read_file(root / "none", text));
    // a file that is a link: it stays one, and the file it leads to is replaced, unless that isn't there
    auto kept = std::filesystem::path(dir) / "kept.json", named = root / "datastore.json";
    assert(plat::write_file_atomic(kept, "one") && !symlink(kept.c_str(), named.c_str()));
    assert(plat::write_file_atomic(named, "two") && std::filesystem::is_symlink(named) && plat::read_file(kept, text) && text == "two");
    assert(!unlink(kept.c_str()) && !plat::write_file_atomic(named, "three"));
    assert(std::filesystem::is_symlink(named) && !std::filesystem::exists(kept));
    // a file the user picked: a plain one (or a link to one) up to a size, and never one that is waited for
    assert(read_picked_file(file, 3, text).empty() && text == "new");
    auto picked = root / "picked";
    assert(!symlink(file.c_str(), picked.c_str()) && read_picked_file(picked, 3, text).empty() && text == "new");
    assert(!truncate(file.c_str(), (2 << 20) + 1));
    assert(read_picked_file(file, 2 << 20, text) == "That file is larger than 2 MB, so it is not a settings backup." && text.empty());
    assert(!unlink(picked.c_str()) && !mkfifo(picked.c_str(), 0600));
    for (const auto& odd : {picked, root, std::filesystem::path("/dev/zero")})
        assert(read_picked_file(odd, 3, text) == "That is not a plain file." && text.empty());
    assert(read_picked_file(root / "none", 3, text) == "That file could not be read." && text.empty());

    // a link of the user's: followed when it leads to a private folder, whose mode stays as it is
    auto real = std::filesystem::path(dir) / "other disk", link = std::filesystem::path(dir) / "link";
    assert(!mkdir(real.c_str(), 0700) && !symlink(real.c_str(), link.c_str()));
    setenv("CINDER_DATA_DIR", link.c_str(), 1);
    assert(plat::data_dir() == link);
    setenv("CINDER_DATA_DIR", (link.native() + "/").c_str(), 1);
    assert(plat::data_dir() == link);
    assert(plat::write_file_atomic(link / "settings.json", "linked") && plat::read_file(real / "settings.json", text) && text == "linked");
    assert(!chmod(real.c_str(), 0755));
    assert(plat::data_dir().empty());
    assert(!stat(real.c_str(), &st) && (st.st_mode & 0777) == 0755);
    // the same for the default folder
    unsetenv("CINDER_DATA_DIR");
    std::filesystem::remove_all(root);
    assert(!symlink(real.c_str(), root.c_str()));
    assert(plat::data_dir().empty() && !chmod(real.c_str(), 0700) && plat::data_dir() == root);
    // a link to nothing, and a file
    std::filesystem::remove_all(real);
    assert(plat::data_dir().empty() && !std::filesystem::exists(real));
    assert(!unlink(root.c_str()) && plat::write_file_atomic(root, "a file") && plat::data_dir().empty());
    std::filesystem::remove_all(dir);
    puts("linux_modes_test: ok");
}
