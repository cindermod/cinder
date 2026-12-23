// Linux test: the folders the "Open Plugins Folder" and "Open Themes Folder" buttons hand to xdg-open
// (ui/data_folder.h, platform/linux/os.cpp) are the ones Cinder made. A fake xdg-open writes down
// whether the path it got exists.
// Run: sh test/data_folder_test.sh (Linux only).
#include <windows.h>
#include <unistd.h>
#include <cstdio>
#include <fstream>
#include <string>
#include "ui/data_folder.h"

void vp_log(const char*, ...) {}
void cinder_open_url_direct(const std::string& url);
std::string cinder_js_open_link(const std::string&) { return {}; }

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    std::string data = argv[1], log = data + "/opened";
    for (const wchar_t* name : {L"userplugins", L"themes"}) {
        std::wstring dir = data_folder(cinder_wide(data), name);
        CreateDirectoryW(dir.c_str(), nullptr);
        unlink(log.c_str());
        cinder_open_url_direct(cinder_utf8(dir));
        std::string line;
        for (int i = 0; i < 500 && line.empty(); i++) {
            usleep(10000);
            std::ifstream f(log);
            std::getline(f, line);
        }
        CHECK(line == "folder " + data + "/" + cinder_utf8(name));
    }
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
