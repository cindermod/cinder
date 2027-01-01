#pragma once
// The zips in the user plugins folder. name.zip is the folder "name" for everything else: its plugin's key, its files'
// paths and with them its checksum are the ones the folder would have.
#include <memory>
#include "core/user_plugins.h"
#include "core/zip_read.h"

namespace userplugins {

inline std::string lower_name(std::string s) {
    for (char& c : s) if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    return s;
}
inline bool zip_file(const std::string& name) { return name.size() > 4 && lower_name(name.substr(name.size() - 4)) == ".zip"; }

class Zips {
public:
    // After the folders' keys are in d.keys: the zip `name` of d.folder. ok: it could be read.
    void add(Disk& d, const std::string& name, bool ok, std::string bytes) {
        const std::string folder = name.substr(0, name.size() - 4), mine = lower_name(folder) + "/";
        for (const std::string& key : d.keys)
            if (lower_name(key).compare(0, mine.size(), mine) == 0) {
                d.notes[key] = "There is also " + name + ". Cinder uses the folder and not the zip.";
                return;
            }
        const auto zip = std::make_shared<Zip>(std::move(bytes), kMaxBytes);
        if (!ok || !zip->problem().empty()) {
            d.broken.push_back({name, folder + "/", ok ? zip->problem() : "it can't be opened, or it is too big."});
            return;
        }
        d.keys.push_back(folder + "/" + zip->index());
        zips_[d.folder + "/" + folder + "/"] = {name, zip};
    }
    // d.read and d.problem with the zips in them.
    void into(Disk& d) const {
        d.read = [zips = zips_, disk = d.read](const std::string& path, std::string& out) {
            for (const auto& [folder, z] : zips)
                if (path.compare(0, folder.size(), folder) == 0) return z.second->read(path.substr(folder.size()), out);
            return disk(path, out);
        };
        // (a zip looks at its own sizes before it unpacks a file)
        if (d.size) d.size = [zips = zips_, disk = d.size](const std::string& path) {
            for (const auto& [folder, z] : zips) if (path.compare(0, folder.size(), folder) == 0) return uint64_t{0};
            return disk(path);
        };
        d.problem = [zips = zips_](const std::string& entry) -> std::pair<std::string, std::string> {
            for (const auto& [folder, z] : zips)
                if (entry.compare(0, folder.size(), folder) == 0) return {z.first, z.second->problem()};
            return {};
        };
    }
    bool empty() const { return zips_.empty(); }

private:
    std::map<std::string, std::pair<std::string, std::shared_ptr<Zip>>> zips_;   // "<folder>/name/" -> the file's name, and it
};

}  // namespace userplugins
