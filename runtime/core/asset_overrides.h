#pragma once
// Asset overrides: another file in place of one of Phoenix's embedded assets (its icons, lottie
// animations, illustrations: "mana/status-idle.svg"), by path (core/asset_overrides.cpp,
// js/@api/Assets.js). On Linux only for a theme's login page for now: plugins' own (js/@api/Assets.js) aren't tried there.
//
// Phoenix rasterises an SVG once per path and size and keeps it, so an override reaches what is
// loaded after it is in: plugins that change icons Phoenix draws from its first frame register
// natively (AssetOverride below), in place before the hook goes in.
#include <string>

// A native plugin's override, made at DLL load (a static): `path` reads as the embedded asset
// `replacement` when `plugin` is on at Discord's start (read once, when the hook goes in: the
// lookup itself takes no lock, and Phoenix keeps the icons it drew anyway, so turning the plugin
// on or off shows after a restart). The replacement must be in the same bundle as `path` (the
// asset folders Phoenix embeds together, e.g. mana/): where it is not, the asset loads as it is.
struct AssetOverride {
    AssetOverride(const char* plugin, const char* path, const char* replacement);
};

// Hooks the embedded asset lookup (patcher: sym_asset_embedded_get) with the native overrides.
// Before Phoenix's first frames (vpcore.cpp first_frame_hooks).
void asset_overrides_install();
// The overrides of JS plugins, as JSON {"<path>": {"path": "<embedded path>"} | {"data": "<file
// contents>"}}, every one at once (they replace the JS ones before; the native ones stay). True
// when the hook is on and took every one (a left-out one is logged with the reason).
bool asset_overrides_set(const std::string& json);
// A theme's own file for `path` (ui/theme_pages.cpp), or "" for none. A plugin's override of the same path goes before it.
// Any thread. False when the hook isn't on or the change could not be applied.
bool asset_overrides_theme(const std::string& path, const std::string& data);
// Whether a file of Discord's is read from somewhere else now. Any thread, takes no lock.
bool asset_overridden(const char* path, size_t len);
// Whether Discord has asked for its login picture since it started. Any thread.
bool asset_login_asked();
// Whether the hook is on.
bool asset_overrides_active();
// Discord draws the Home button's icon from the file's bytes, without its name. So the hook keeps a copy of what Discord was given
// for icons/Clyde.svg: whether these bytes are that file, and how large it is (0: no such file yet; more than one when a plugin
// replaced it meanwhile). Any thread, takes no lock.
bool asset_is_home_icon(const void* data, size_t len);
size_t asset_home_icon_size(size_t k = 0);
