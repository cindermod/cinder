#include "core/platform.h"
#include <cassert>
#include <cstdlib>
#include <sys/stat.h>
#include <unistd.h>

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
    std::string text;
    assert(plat::read_file(file, text) && text == "new");
    std::filesystem::remove_all(dir);
}
