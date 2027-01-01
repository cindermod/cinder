#pragma once
#include <cstdint>
#include <string>
#include <vector>
#include "ui/login_first.h"
#include "ui/theme_pages.h"

// Themes: colour overrides for Phoenix's theme tokens, loaded from %LOCALAPPDATA%\Cinder\themes.
// See docs/themes-research.md. Phoenix keeps every colour of a theme in one table of u32 RGBA
// values indexed by token; Cinder writes its overrides into those tables (the built-in ones and
// every table Phoenix resolves later) and restores the originals when a theme is turned off.

struct ThemeInfo {
    std::string file;          // file name inside the themes folder (UTF-8); of a theme with ours: the name it would have there
    std::string name, author, description;
    bool enabled = false;
    bool ours = false;         // comes with Cinder (runtime/themes): there is no file of it in the folder
    int only = -1;             // it has colours for Discord's dark theme (0) or its light one (1) alone; -1: for both, or none
    int colours = 0;           // overrides this theme sets
    int icons = 0;             // pictures in it that can be used (ui/theme_assets.h)
    bool tray = false;         // one of them is for the tray
    bool taskbar = false;      // one of them is for the taskbar or its badge
    bool home = false;         // one of them is for the Home button
    int sounds = 0;            // sounds in it that can be used
    bool peek = false;         // it has a character that looks out of a boost message (ui/theme_lottie.h)
    bool boost_row = false;    // it has an animation for the boost row
    bool sounds_on = true;     // "Use this theme's sounds" on its card
    std::vector<std::string> notes;   // what could not be used (unknown variables, rules, ...)
    uint64_t revision = 0;    // shared by a folder load, unchanged when a switch is clicked
};

inline const ThemeInfo* theme_for_switch(const std::vector<ThemeInfo>& list, uint64_t revision, size_t index) {
    return revision && index < list.size() && list[index].revision == revision ? &list[index] : nullptr;
}

// Finds Phoenix's theme functions, reads the token names, loads the theme files and hooks the
// theme resolver. Call once at startup, before Phoenix builds its first theme.
bool themes_init(uint8_t* exe_base);
bool themes_ready();
// Where the login page's background is from, of the themes that are on. Any thread.
LoginFrom themes_login_from();
// The pages' own backgrounds of the themes that are on, for each page the one turned on last. fn is called with them now and after
// every change, on any thread and with no lock of this file held. One listener.
void themes_on_pages(void (*fn)(const theme_pages::Pages&));
// The picture behind a page is there: everything is drawn again. Or why it can't be used (not ""), for the cards of the themes
// that have it. Any thread.
void themes_page_picture(const std::shared_ptr<const std::string>& file, const std::string& why);
// The active theme's colour for a token ("text-muted", ...) as 0xRRGGBBAA, or fallback. UI thread,
// with Phoenix's App*.
uint32_t themes_token(void* app, const char* name, uint32_t fallback);
// One of Nitro's colour themes is on: Discord paints its gradient in place of the large backgrounds. UI thread, as above.
bool themes_under_gradient(void* app);
// What a token has now in the theme on the screen (0xRRGGBBAA), 0 when that isn't known. UI thread.
uint32_t themes_on_screen(const char* token);
// While it lives, Discord draws with `rgba` where it takes the colour `token` from the theme on the screen. UI thread, for the
// length of one call into Phoenix. One at a time: inside another one it does nothing.
class ThemesDrawWith {
public:
    ThemesDrawWith(const char* token, uint32_t rgba);
    ~ThemesDrawWith();
    ThemesDrawWith(const ThemesDrawWith&) = delete;
private:
    bool on_ = false;
};

// The colours of the theme on screen for plugins: `var(--text-muted)` in an element's style, an icon's color.
// themes_look: UI thread, before a frame or in one. Reads the theme's colours when Discord made a theme or Cinder wrote to
// one since the last look, and if they are others now, calls the listeners. Costs a load when nothing happened.
// themes_colour: any thread; one of them by the CSS variable's name without "--" (Discord's old and web-only names stand
// for the nearest one), as 0xRRGGBBAA. False: no such name, or the theme isn't known (yet).
void themes_look(void* app);
bool themes_colour(const std::string& name, uint32_t* rgba);
void themes_on_colours(void (*fn)());

// A role's header in the member list was painted in this colour. Finds which of the theme's colours that can be, tells
// core/header_color.h their value with every change of theme, and returns their names for the log.
std::string themes_header_color(uint32_t rgba);

// Re-reads the theme files and the enabled list on a thread of its own, and then applies them.
void themes_reload();
// Writes the current overrides into every known colour table and repaints. UI thread only, outside
// a frame (a click or switch callback), with Phoenix's App*.
void themes_apply(void* app);

// From the hooks that draw, on the UI thread: at the first frame after themes_init, uses the enabled themes and the plugins'
// colours if Discord made its theme before the hook was in. Does nothing after that.
void themes_first_frame(void* app);

std::vector<ThemeInfo> themes_list();
void themes_set_enabled(const std::string& file, bool on);
void themes_set_sounds(const std::string& file, bool on);
std::wstring themes_dir();

// The pictures and sounds of the themes that are on, for each name the one turned on last. fn is called with them now and after
// every change, on any thread and with no lock of this file held.
namespace theme_assets { struct Media; }
void themes_on_media(void (*fn)(const theme_assets::Media&));

// Plugin colours (ClientTheme): token names and the default colours as JSON {names, dark, light?,
// darker?, current?} ("" before themes are ready; light and darker once Phoenix has made its themes; current is the base
// last resolved), and a plugin's {token, 0xRRGGBBAA} lists for the dark-family themes, for light, and for darker if it isn't
// to have the dark ones (all empty clear it; theme files still win). Returns how many tokens were known, -1 when not ready.
std::string themes_defaults_json();
int themes_set_plugin_colors(const std::string& plugin, const std::vector<std::pair<std::string, uint32_t>>& dark,
                             const std::vector<std::pair<std::string, uint32_t>>& light,
                             const std::vector<std::pair<std::string, uint32_t>>& darker = {});
