#pragma once
// Plugin registry. Same shape as Vencord's definePlugin + definePluginSettings:
//   { name, description, authors, options: { key: { type, description, default } } }
// so a ported Vencord plugin declares its settings the same way. Values live in
// settings.json under plugins.<name>.<key>; "enabled" is the plugin toggle.
// Each plugin lives in plugins/<name>/ with its definition in index.ts(x), as in Vencord; native
// hooks go in native.cpp next to it (NativePatch below). JS plugins register here at startup.
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>
#include "json.hpp"

enum class OptionType { Boolean, String, Number, Select };

struct SelectChoice {
    const char* label;
    nlohmann::json value;
};

struct PluginOption {
    const char* key;
    OptionType type;
    const char* description;
    nlohmann::json def;                     // default value
    std::vector<SelectChoice> choices = {}; // Select only
    bool multiline = false;                 // String only: edited in a multi-line box (Vencord's STRING multiline)
    std::vector<double> markers = {};       // Number from a SLIDER: -/+ step between these (sorted); empty = step 1
    bool unavailable = false;               // of Vencord's, but not on Cinder: always disabled, and its page says so
    // What counts for a saved value that can't be this option's, where the default would show or send more than somebody
    // may have wanted (definePluginSettings' ifUnreadable). Not set: the default.
    std::optional<nlohmann::json> unreadable = {};
    std::optional<double> minimum = {}, maximum = {};  // NUMBER editor limits, including zero
    const char* title = nullptr;            // the plugin's own name for it (displayName); without one it comes from the key
    const char* placeholder = nullptr;      // what an empty text field says
};

// Whether a saved value can be the option's. js/cinder.js (optionFits) says the same of what a plugin's own store
// reads; test/odd_settings.json has the cases for both.
inline bool option_fits(const PluginOption& o, const nlohmann::json& v) {
    switch (o.type) {
    case OptionType::Boolean: return v.is_boolean();
    case OptionType::Number: return v.is_number();
    case OptionType::String: return v.is_string();
    case OptionType::Select:
        for (const SelectChoice& c : o.choices) if (c.value == v) return true;
        return o.choices.empty();
    }
    return true;
}

struct PluginDef {
    const char* name;
    const char* description;
    std::vector<const char*> authors;
    std::vector<PluginOption> options;
    // COMPONENT settings (Vencord's OptionType.COMPONENT): drawn by the plugin's own component as
    // an element tree in UI slot "setting:<plugin>:<key>" (cinder/ui.js), after the options.
    std::vector<const char*> components;
    bool enabledByDefault = false;          // no plugin that comes with Cinder starts on (test/defaults_test.mjs)
    // Vencord's start(): runs once at load, after the core hooks. Register patches here
    // (context menus, gateway handlers); they only take effect while the plugin is enabled.
    void (*start)() = nullptr;
    // Set: the plugin is off in this version of Discord whatever its switch says, and this is why (core/broken.h).
    const char* off = nullptr;
    // What of it doesn't work here though the rest does: a line for its card, and one line each for its page. Null: nothing.
    const char* part = nullptr;
    const char* note = nullptr;
    std::vector<uint64_t> author_ids;   // the authors' Discord ids, in the order of authors, 0 for none (core/plugin_authors.h)
    size_t more_authors = 0;   // a user plugin's that authors leaves out
    bool file_name = false;   // a user plugin that has not run yet, or that names none: its name is its file's, which the log must not have
#if defined(_M_ARM64)
    // Windows ARM64: why the plugin can't run here (js/cinder.js describe(): unusable, with its
    // notes), or nullptr. Its card says so and its switch stays off.
    const char* arm64_off = nullptr;
#endif
    // One sentence each, from the plugin's `privacy` and `security`: the page shows them under the description.
    std::vector<const char*> privacy, security;
    // Set: a plugin of the user's own, and the line that says nobody at Cinder checked it (core/plugin_notes.h). It
    // stands above the description, where nothing the plugin says can push it away.
    const char* unchecked = nullptr;
    // The plugin of a file that isn't in the plugins folder any more. It keeps its place in the list and is shown nowhere.
    bool gone = false;
    const char* link = nullptr;   // ... the server that it was downloaded from
    // A replacement needs its own confirmation even if the same files are back.
    std::shared_ptr<const std::string> removal;
    const char* siblings = nullptr;   // names shown on the removal prompt
    const char* file = nullptr;   // a user plugin's file, folder or zip in the plugins folder
    // The user's plugins folder has this plugin of Cinder's too, whole or in part: which one is used, in a sentence; the
    // button for the other one, or null; the rest, in lines. swap_mine: the user's is used.
    const char* swap = nullptr;
    const char* swap_button = nullptr;
    const char* swap_details = nullptr;
    bool swap_mine = false;
    const char* cpp = nullptr;   // a user plugin with C++: what its page says about that (core/native_plugins.h), lines
    const char* cpp_button = nullptr;
    bool cpp_bad = false, cpp_ask = false;   // cpp_ask: cpp is the question before a build
    int live = -1;   // live reload of a user plugin: -1 it can't have it, 0 off, 1 on
    bool required = false;   // a built-in that runs even with a saved false, as in cinder.js
    const char* state = nullptr;   // why it doesn't run though it is switched on, or what went wrong with it: for its page
    uint64_t revision = 0;   // assigned by the registry each time a definition is installed

    // Both settings windows must agree about the switch and its saved choice.
    // No value means the user can change it. A missing host feature still takes priority.
    std::optional<bool> fixed_enabled() const {
        if (off) return false;
#if defined(_M_ARM64)
        if (arm64_off) return false;
#endif
        if (required) return true;
        return std::nullopt;
    }
};

// A plugin keeps its slot on reload. Its controls need not keep their keys, types or choices.
inline const PluginOption* plugin_option_for(const PluginDef* p, uint64_t revision, size_t index, OptionType type) {
    if (!p || p->gone || !revision || p->revision != revision || index >= p->options.size()) return nullptr;
    const auto& option = p->options[index];
    return option.type == type && !option.unavailable ? &option : nullptr;
}

PluginOption plugin_bool(const char* key, const char* description, bool def);

// A plugin's native side (Vencord: a plugin's native.ts). plugins/<name>/native.cpp holds the
// hooks a TSX plugin cannot do from JS (per-frame drawing, per-keystroke work) and registers them:
//     static NativePatch reg{"CharacterCounter", install};
// install() runs once at load, before JS starts; the hooks must check the plugin's enabled flag
// (cinder_plugin_enabled) and settings (cinder_setting) themselves. The plugin's definition and
// settings stay in its index.tsx.
// portable: the hooks use only symbols from the map, the hooked functions' arguments and struct
// offsets from cinder_field (turning themselves off on kNoField), and were compared on every build
// Cinder supports, so install() also runs on builds whose struct offsets are not checked; the
// others wait for the checked build. It runs on every platform whose build compiles the plugin:
// a symbol the platform's patcher does not find (cinder_symbol_opt null) must turn it off.
// Whether it works on this Discord is the feature "hook.<plugin>" (core/features.h), which the plugin's page and
// `cinder --status` read: yes when install() put a hook in. One that makes no hook at start says so with
// cinder_feature_says, one that this platform has no code for with cinder_feature_none.
// feature: another feature that this patch alone provides ("text.replyName").
using NativeInstallFn = std::function<void()>;
struct NativePatch {
    const char* plugin;
    NativeInstallFn install;
    bool portable;
    const char* feature;
    bool users = false;   // of a user plugin (core/user_native.h): Cinder's own of that name are left out then
    NativePatch(const char* plugin, NativeInstallFn install, bool portable = false, const char* feature = nullptr);
};
// Runs every registered NativePatch's install() (only the portable ones when portable_only). Returns the
// plugins whose native side waits for the checked build ("A, B"), "" when none does.
std::string cinder_install_native_patches(bool portable_only = false);
// The plugins whose native side is left out by it (core/broken.h).
void cinder_native_patches_skip(bool (*skip)(const char* plugin));
#if defined(_M_ARM64)
// Installs none and logs which plugins' native sides stay off, and why (Windows ARM64).
void cinder_log_native_patches_skipped(const char* why);
// Whether a plugin has a native side (a NativePatch or a NativeHelper): Cinder's plugin page says
// when that is off (Windows ARM64).
bool cinder_plugin_has_native(const std::string& plugin);
// Sets (why: the reason) or clears (nullptr) a plugin's arm64_off by name: core/js.cpp after the
// hooks went in (Windows ARM64).
void cinder_plugin_set_arm64_off(const std::string& plugin, const char* why);
#endif

// A function a plugin's native.cpp offers to its index.ts, like an export of a Vencord plugin's
// native.ts. The plugin calls it as VencordNative.pluginHelpers.<Plugin>.<name>(...args); fn gets
// the arguments as a JSON array and returns JSON (null for undefined). It runs on the JS thread,
// synchronously (a Vencord plugin's `await` on it still works):
//     static NativeHelper clear{"MessageLogger", "clearHistory", clear_history};
using NativeHelperFn = std::function<nlohmann::json(const nlohmann::json& args)>;
// portable: the helper only uses Cinder's own state (no Phoenix offsets), so it runs on every
// build and platform, not only where the native patches were installed.
struct NativeHelper {
    const char* plugin;
    const char* name;
    NativeHelperFn fn;
    bool portable;
    bool users = false;   // as above
    NativeHelper(const char* plugin, const char* name, NativeHelperFn fn, bool portable = false);
};
const NativeHelper* cinder_native_helper(const std::string& plugin, const std::string& name);
std::vector<std::string> cinder_native_helper_names(const std::string& plugin);

// A reader keeps one list of immutable definitions for the whole draw, even if a
// plugin reloads in the meantime. Use pin() for a single record that must outlive
// the list. The strings still belong to the plugin's backing store.
class PluginList {
public:
    using Record = std::shared_ptr<const PluginDef>;
    using Records = std::vector<Record>;
    struct Iterator {
        std::shared_ptr<const Records> rows;
        size_t i;
        const PluginDef& operator*() const { return *(*rows)[i]; }
        Iterator& operator++() { i++; return *this; }
        bool operator!=(const Iterator& o) const { return i != o.i; }
    };
    PluginList();
    size_t size() const { return rows->size(); }
    Record pin(size_t i) const { return i < size() ? (*rows)[i] : nullptr; }
    const PluginDef& operator[](size_t i) const & { return *(*rows)[i]; }
    const PluginDef& operator[](size_t) const && = delete;
    const PluginDef& back() const & { return *rows->back(); }
    const PluginDef& back() const && = delete;
    Iterator begin() const { return {rows, 0}; }
    Iterator end() const { return {rows, size()}; }
private:
    std::shared_ptr<const Records> rows;
};
inline PluginList cinder_plugins() { return {}; }
// Text in a plugin definition may still be on an earlier frame. Reuse an
// existing copy for equal strings. Never use a display string as an identity.
const char* cinder_plugin_text(const std::string& s);
// The plugin of that name is this one from now on, or it is new.
void cinder_plugin_put(const PluginDef& def);
// Another number after each change of the list above, for a window that draws it only when something is new. Any thread.
uint64_t cinder_plugins_generation();
// Adds a plugin defined at runtime (JS plugins).
void cinder_register_plugin(const PluginDef& def);
// What the hooks that went in mean for a registered plugin (js/cinder.js hostReady): its off, or its part and note.
// The texts must stay.
void cinder_plugin_lacks(const std::string& name, const char* off, const char* part, const char* note);
void cinder_plugin_state(const std::string& name, const char* text);   // its state
// { "plugins": { "<name>": { "enabled": ..., "<key>": <default>, ... } } }
nlohmann::json cinder_default_settings();
