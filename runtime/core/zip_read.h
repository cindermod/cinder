#pragma once
// A plugin in a zip (<userplugins>/name.zip), read in memory: nothing is ever written to the disk. The zip is somebody
// else's file, so what doesn't fit together is refused as a whole, with a sentence for the plugin's page. Only the
// files that a plugin asks for are unpacked. test/user_zips_test.cpp runs it.
#include <cstdint>
#include <map>
#include <string>
#include <vector>

namespace userplugins {

class Zip {
public:
    enum class Kind { Plugin, Theme };
    // A theme has a root theme.json and no code. Nothing is extracted to disk.
    // Opens it: finds the plugin inside. max_bytes: how much may come out of it in all, over every read().
    Zip(std::string bytes, size_t max_bytes, Kind kind = Kind::Plugin);
    // Why it can't be used, in a sentence, or "". A file that is damaged is only noticed when it is read.
    const std::string& problem() const { return problem_; }
    // "index.tsx" (or .ts, .jsx, .js), lying at the top of the plugin.
    const std::string& index() const { return index_; }
    // The code in it, by the paths read() takes, in lower case.
    std::vector<std::string> names() const;
    // A file of the plugin, by its path in there. As on Windows and macOS, "Utils.ts" is "utils.ts" too. False: there is
    // none, or it can't be unpacked (problem()).
    bool read(const std::string& path, std::string& out);
    // The same for a theme's picture or sound, of at most max bytes: "" or why not. One that is damaged leaves the rest
    // of the zip readable.
    std::string read_one(const std::string& path, size_t max, std::string& out);

private:
    struct Entry { uint32_t crc, packed, size, at; uint16_t method, flags; };
    std::string open(Kind kind);
    std::string unpack(const std::string& name, const Entry& e, std::string& out);
    std::string bytes_, problem_, index_, root_;
    size_t left_;
    std::map<std::string, Entry> files_;   // the code in it, by its path in lower case
};

uint32_t crc32(const std::string& s);
// Raw deflate, of a text whose size is known. False: it isn't that.
bool inflate(const std::string& packed, size_t size, std::string& out);

}  // namespace userplugins
