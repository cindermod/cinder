#pragma once
// Plugins and parts that Discord's newest version broke, turned off until a Cinder update fixes
// them. The launcher writes the list to <data dir>/blocked.json; it checks the list's signature and
// leaves out what the installed Cinder already fixes. The list can only turn things off, for one
// platform and one Discord version, from Discord's next start. A list that is missing, damaged, too
// big or for another build changes nothing.
//
//   {"format": 1, "entries": [{"platform": "windows", "build": "2.0.101321", "plugins": ["PinDMs"],
//    "features": ["text.typing"], "symbols": ["dm_sort_key"], "why": "Discord changed its list of chats"}]}
//
// build      Discord's version. On Linux its release number, "2.0.20261217224052.105", as cinder --status shows it
// plugins    off; what the user chose stays saved. The hooks in the plugin's own native.cpp stay out, but
//            not those that Cinder puts in for several plugins (the voice rows for RoleColorEverywhere,
//            the text painting for MessageLogger): for these name the symbols too
// features   js/cinder.js says "missing" for them, so a plugin that only works through them is off.
//            This removes no hook: name the hook's symbols too
// symbols    as if the patcher had not found them, so what hooks or calls them is off
// type       absent or "off". An entry of another type is ignored, so a later list can say more. A
//            later key that narrows an entry down needs a new type: this version would not see it
#include <filesystem>
#include <map>
#include <set>
#include <string>

struct BrokenList {
    std::map<std::string, std::string> plugins, features;   // name -> why ("" when the list gives no reason)
    std::set<std::string> symbols;
    int refused = 0;   // names left out because Cinder needs them (cinder_broken_needed)
};

// Settings, Updater and NoTrack, and what they work with: never turned off by a list.
bool cinder_broken_needed_plugin(const std::string& name);
bool cinder_broken_needed_feature(const std::string& name);
bool cinder_broken_needed_symbol(const std::string& name);

// What the list says for this platform and build ("phoenix-2.0.101321" or "2.0.101321"). Never throws.
BrokenList cinder_broken_parse(const std::string& text, const std::string& platform, const std::string& build);

// Reads dir/blocked.json and turns off what it names for this build. Right after the symbol map is
// loaded and before the first hook. Never throws.
void cinder_broken_apply(const std::filesystem::path& dir);
// What was turned off (empty before cinder_broken_apply). js/cinder.js gets it as hostInfo().off.
const BrokenList& cinder_broken();
