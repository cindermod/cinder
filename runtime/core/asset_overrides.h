#pragma once
// Asset overrides: another file in place of one of Phoenix's embedded assets (its icons, lottie
// animations, illustrations: "mana/status-idle.svg"), by path (core/asset_overrides.cpp,
// js/@api/Assets.js). Windows and Linux.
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
// Before Phoenix's first frames (vpcore.cpp: early_hooks on Windows, first_frame_hooks on Linux).
void asset_overrides_install();
// The overrides of JS plugins, as JSON {"<path>": {"path": "<embedded path>"} | {"data": "<file
// contents>"}}, every one at once (they replace the JS ones before; the native ones stay). True
// when the hook is on and took every one (a left-out one is logged with the reason).
bool asset_overrides_set(const std::string& json);
// Whether the hook is on.
bool asset_overrides_active();
