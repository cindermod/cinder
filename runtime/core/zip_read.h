#pragma once
// A plugin in a zip (<userplugins>/name.zip), read in memory: nothing is ever written to the disk. The zip is somebody
// else's file, so what doesn't fit together is refused as a whole, with a sentence for the plugin's page. Only the
// files that a plugin asks for are unpacked. test/user_zips_test.cpp runs it.
#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace userplugins {

class Zip {
public:
    enum class Kind { Plugin, Theme, Several };
    // A theme has a root theme.json and no code. Nothing is extracted to disk.
    // Several: a whole repository, or a zip with more than one plugin. core/user_pick.h looks for them. What isn't theirs
    // doesn't spoil it: links are left out, and of two files with one name only the plugin that has them can't be used.
    // Opens it: finds the plugin inside. max_bytes: how much may come out of it in all, over every read().
    Zip(std::string bytes, size_t max_bytes, Kind kind = Kind::Plugin);
    // Why it can't be used, in a sentence, or "". A file that is damaged is only noticed when it is read.
    const std::string& problem() const { return problem_; }
    // "index.tsx" (or .ts, .jsx, .js), lying at the top of the plugin.
    const std::string& index() const { return index_; }
    // The code in it, by the paths read() takes, in lower case.
    std::vector<std::string> names() const;
    // A file of the plugin, by its path in there, or any other file when "?text" stands behind it (core/user_plugins.h
    // text_path()). As on Windows and macOS, "Utils.ts" is "utils.ts" too. False: there is
    // none, or it can't be unpacked (problem()).
    bool read(const std::string& path, std::string& out);
    // Several: every file with code as it is written there, whether one is, and whether its name is there twice.
    std::vector<std::string> written() const;
    bool has(const std::string& path) const;
    bool twice(const std::string& path) const;
    // Several: how any other file is written there, by its path in lower case, or "".
    std::string other(const std::string& path) const;
    // What stands behind the list of files: in a repository's zip from GitHub, the commit it was made of.
    const std::string& comment() const { return comment_; }
    void allow(size_t max_bytes) { left_ = max_bytes; }   // from now on, over every read()

private:
    struct Entry { uint32_t crc, packed, size, at; uint16_t method, flags; };
    std::string open(Kind kind);
    std::string unpack(const std::string& name, const Entry& e, std::string& out);
    std::string bytes_, problem_, index_, root_, comment_;
    size_t left_;
    std::map<std::string, Entry> files_;   // the code in it, by its path in lower case
    std::map<std::string, std::pair<std::string, Entry>> others_;   // what isn't code: its path in lower case -> as written, and it
    std::map<std::string, std::string> written_;   // Several: that path -> as it is written there
    std::set<std::string> twice_;
};

uint32_t crc32(const std::string& s);
// A zip of files that aren't packed, by their path in it: the same files give the same bytes.
std::string stored_zip(const std::map<std::string, std::string>& files);
// Raw deflate, of a text whose size is known. False: it isn't that.
bool inflate(const std::string& packed, size_t size, std::string& out);

}  // namespace userplugins
