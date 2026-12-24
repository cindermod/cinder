#pragma once
#include <cstdint>
#include <string>
#include <vector>

// Themes: colour overrides for Phoenix's theme tokens, loaded from %LOCALAPPDATA%\Cinder\themes.
// See docs/themes-research.md. Phoenix keeps every colour of a theme in one table of u32 RGBA
// values indexed by token; Cinder writes its overrides into those tables (the built-in ones and
// every table Phoenix resolves later) and restores the originals when a theme is turned off.

struct ThemeInfo {
    std::string file;          // file name inside the themes folder (UTF-8)
    std::string name, author, description;
    bool enabled = false;
    int colours = 0;           // overrides this theme sets
    std::vector<std::string> notes;   // what could not be used (unknown variables, rules, ...)
};

// Finds Phoenix's theme functions, reads the token names, loads the theme files and hooks the
// theme resolver. Call once at startup, before Phoenix builds its first theme.
bool themes_init(uint8_t* exe_base);
bool themes_ready();
// The active theme's colour for a token ("text-muted", ...) as 0xRRGGBBAA, or fallback. UI thread,
// with Phoenix's App*.
uint32_t themes_token(void* app, const char* name, uint32_t fallback);
// The same for a variable of Discord's CSS ("background-primary", "text-normal", ...): the token that stands for it.
uint32_t themes_css_colour(void* app, const std::string& name, uint32_t fallback);

// A role's header in the member list was painted in this colour. Finds which of the theme's colours that can be, tells
// core/header_color.h their value with every change of theme, and returns their names for the log.
std::string themes_header_color(uint32_t rgba);

// Re-reads the theme files and the enabled list (no colours change until themes_apply).
void themes_reload();
// Writes the current overrides into every known colour table and repaints. UI thread only, outside
// a frame (a click or switch callback), with Phoenix's App*.
void themes_apply(void* app);

// From the hooks that draw, on the UI thread: at the first frame after themes_init, uses the enabled themes and the plugins'
// colours if Discord made its theme before the hook was in. Does nothing after that.
void themes_first_frame(void* app);

std::vector<ThemeInfo> themes_list();
void themes_set_enabled(const std::string& file, bool on);
std::wstring themes_dir();

// Plugin colours (ClientTheme): token names and the default colours as JSON {names, dark, light?,
// current?} ("" before themes are ready; light once Phoenix has made its themes; current is the base
// last resolved), and a plugin's {token, 0xRRGGBBAA} lists for the dark-family themes and for light
// (both empty clear it; theme files still win). Returns how many tokens were known, -1 when not ready.
std::string themes_defaults_json();
int themes_set_plugin_colors(const std::string& plugin, const std::vector<std::pair<std::string, uint32_t>>& dark,
                             const std::vector<std::pair<std::string, uint32_t>>& light);
