// The colours of Cinder's own card at the top of its settings page (ui/native_page.cpp cinder_banner). The card is the
// same flame orange on every theme, so its text can't take the theme's colours: each has to be readable on kBack
// (test/card_colors_test.cpp: a contrast of 4.5 or more, WCAG's AA for text of this size). 0xRRGGBBAA.
#pragma once
#include <cstdint>

namespace card {
inline constexpr uint32_t kBack = 0xf6a874ff, kTitle = 0x1b0d05ff, kText = 0x2a1609ff;
inline constexpr uint32_t kLink = 0x0a3f87ff, kLinkHover = 0x05254fff;   // link blue, darker under the mouse
}  // namespace card
