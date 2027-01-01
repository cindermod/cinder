#pragma once
#include "core/zip_read.h"
#include <vector>

namespace zip_fixture {
struct File {
    std::string name, data;                 // data: as it is in the zip
    int method = 0;
    long long size = -1;                    // unpacked, -1: as long as data
    uint32_t crc = 0, mode = 0, flags = 0;
    bool own_crc = false;
    std::string local;                      // the name in front of the data, when it is another one
};
static void put(std::string& s, uint64_t v, int n) { for (int i = 0; i < n; i++) s += (char)(v >> (8 * i)); }
static std::string zip(const std::vector<File>& files, const std::string& comment = "") {
    std::string out, list;
    for (const File& f : files) {
        const size_t at = out.size(), size = f.size < 0 ? f.data.size() : (size_t)f.size;
        const uint32_t crc = f.own_crc ? f.crc : userplugins::crc32(f.data);
        const std::string& local = f.local.empty() ? f.name : f.local;
        put(out, 0x04034b50, 4); put(out, 20, 2); put(out, f.flags, 2); put(out, f.method, 2); put(out, 0, 4);
        put(out, crc, 4); put(out, f.data.size(), 4); put(out, size, 4); put(out, local.size(), 2); put(out, 0, 2);
        out += local + f.data;
        put(list, 0x02014b50, 4); put(list, 0x0314, 2); put(list, 20, 2); put(list, f.flags, 2); put(list, f.method, 2); put(list, 0, 4);
        put(list, crc, 4); put(list, f.data.size(), 4); put(list, size, 4); put(list, f.name.size(), 2); put(list, 0, 2); put(list, 0, 2);
        put(list, 0, 2); put(list, 0, 2); put(list, (uint64_t)f.mode << 16, 4); put(list, at, 4);
        list += f.name;
    }
    const size_t start = out.size();
    out += list;
    put(out, 0x06054b50, 4); put(out, 0, 4); put(out, files.size(), 2); put(out, files.size(), 2);
    put(out, list.size(), 4); put(out, start, 4); put(out, comment.size(), 2);
    return out + comment;
}
}  // namespace zip_fixture
