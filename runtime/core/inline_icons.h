#pragma once
// Icons inside text (Vencord <svg> elements and Phoenix's own icons). See core/inline_icons.cpp.
#include <cstdint>
#include <string>

bool inline_icons_init(uint8_t* exe);
bool inline_icons_available();
// The marker text for an icon: `path` is one of Phoenix's assets ("icons/Screen.svg") when `svg` is
// empty, else `svg` is SVG markup. rgba 0xRRGGBBAA (alpha 0: the text's colour); size in px (0: fit
// the line). "" if icons can't be drawn.
std::string inline_icon_marker(const std::string& path, const std::string& svg, uint32_t rgba, float size);
// The same with the text of the Tooltip around the icon (Windows: shown while the icon is hovered,
// ui/tooltip.cpp); "" is inline_icon_marker. Not on macOS (platform/mac/decor_mac.cpp).
// theme: the CSS variable the colour comes from, without "--" ("": none). Then the icon has the theme's colour and follows
// it, in texts that are drawn already too; rgba is for when the theme has none of that name or can't be read.
std::string inline_icon_marker_tip(const std::string& path, const std::string& svg, uint32_t rgba, float size,
                                   const std::string& tip, const std::string& theme = std::string());
// The marker text for an image (Vencord's <img>): fetched from `url` (Discord CDN over HTTPS, no redirects), drawn
// w x h px from the marker's top-left with rounded corners. "" if images can't be drawn.
// in_text: for Phoenix's own text (an avatar before a name): the marker takes about 1.5em and the
// image is fitted into it, centred on the line.
std::string inline_image_marker(const std::string& url, float w, float h, float radius, bool in_text = false);
// Whether that image is there to be drawn: false while it loads, and when it can't be loaded.
bool inline_image_ready(const std::string& url, float w, float h, float radius);
// The same, and nothing can be seen through it when it is drawn round.
bool inline_image_solid(const std::string& url, float w, float h, float radius);
// A picture of Cinder's own (ui/theme_home.cpp): made from BGRA pixels, straight alpha, at most 1920 x 1080, and painted from
// a paint hook. Null and false where pictures can't be drawn.
bool inline_images_available();
bool inline_images_here();      // the same for this system, known before inline_icons_init
void* inline_image_make(const uint8_t* bgra, int w, int h);
// The picture at `bounds` (x, y, width, height), only as far as it is inside `area`, whose corners are `radii`.
bool inline_image_paint_in(void* window, const float* area, const float* bounds, const float* radii, void* image, uint32_t frame);
// Any thread, once, when nobody is going to paint it any more: whoever still gives it to paints keeps it until they are over.
// Its memory goes back at once, and Phoenix's windows take it out of the graphics memory after their next frames. One that a
// paint has just now goes with a later call; null: only those.
void inline_image_free(void* image);
bool inline_image_paint(void* window, const float* bounds, float radius, void* image);
// Text as a screen reader should say it: no icon and image markers, an icon's tooltip in the icon's place. Never longer
// than before. True when something changed.
bool inline_icons_spoken(std::string& text);
// UI thread: whether the paint_image that runs now was called for such an image (platform/linux/grey_images.cpp).
bool inline_image_painting();
// A picture of Cinder's own, from w x h pixels it has: 0xAARRGGBB, straight alpha. All three on the UI thread. Null when
// pictures can't be drawn.
struct OwnPicture;
OwnPicture* own_picture(const uint32_t* pixels, uint32_t w, uint32_t h);
// While a window is painted: draws it into bounds {x, y, w, h}, logical pixels. False (logged): that failed.
bool own_picture_paint(const OwnPicture* picture, void* window, const float bounds[4]);
void own_picture_free(OwnPicture* picture);
// From the TextLayout paint hook (render.cpp): draws the markers of the text being painted.
void inline_icons_paint(uint8_t* state, uint8_t pass, void* window, void* app);
// Whether pictures (avatars, previews) are drawn; without them their place stays blank.
bool inline_pictures_on();
#ifdef __linux__
// Whether the paint_line hook recolours text (render_line_runs), message bodies included.
bool inline_line_colours();
#endif
// Discord's styled display names (ui/display_name.cpp) are painted glyph by glyph, not through
// text_paint: draws the markers of `t` (n bytes) from where those glyphs are. g: the painted glyphs in
// order, each with the byte it starts at and its origin (x, baseline y), in window pixels. Returns
// how many were drawn; first (if given): the first one's bounds {x, y, w, h} and its baseline.
// x_end: where the glyph's room ends (0: unknown).
struct InlineGlyph { size_t idx; float x, y, x_end; };
int inline_icons_paint_glyphs(const uint8_t* t, size_t n, const InlineGlyph* g, size_t ng, float font_size,
                              void* window, void* app, float first[5]);
