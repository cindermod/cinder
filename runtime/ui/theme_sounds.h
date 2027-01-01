#pragma once
// The sounds of a theme (ui/theme_assets.h) in place of Discord's own: new messages, the call ring, joining and leaving,
// mute, deafen and push to talk. Only what Discord plays anyway: a sound that is turned off there stays silent, and the
// volume is the one it would have had, with NotificationVolume's share already in it. A louder file is turned down to
// Discord's own.
#include <cstddef>

// After themes_init. Changes nothing in Discord until a theme with sounds is on.
void theme_sounds_install();
// Why sounds can't be changed here, for a theme's card on the Themes page, or "".
const char* theme_sounds_note();

// Which of a theme's sounds stands for a file of Discord's ("message1" of "sounds/message1.mp3"): a theme_assets::Sound,
// -1 for none. Each holds for Discord's other sets of it too (halloween_, winter_, the sound packs). The two rings of
// SecretRingToneEnabler stay what they are.
int theme_sound_for(const char* name, size_t len);
