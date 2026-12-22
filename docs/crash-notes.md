# Crash notes

When Discord closes while Cinder is doing something, the next start leaves out only what was running. For that, Cinder keeps a note of what it is doing right now, in a place that survives a crash.

Used on iOS, for both of Discord's clients. Desktop has its own, coarser way and doesn't use this. The format has nothing of iOS in it, so desktop could.

## The note

A file of 4096 bytes, mapped into memory (`MAP_SHARED`). Writing to it is a memory write. When the app crashes, the system still has the page, so the next start reads what was there. No disk access per call. After a loss of power the note can be old; then its times don't fit and nothing is blamed.

All fields are 32-bit numbers, little endian. Times are seconds since 1970.

| Word | Field |
| --- | --- |
| 0 | `0x4E444E43` ("CNDN") |
| 1 | format: 1 |
| 2 | phase. 0: starting. 1: open, in front of the user. 2: away: in the background, being closed, or ended by itself |
| 3 | beat: the last time the app was seen alive, every second while it is open |
| 4 | when this start began |
| 5 | the last time the system said that memory is short, or 0 |
| 8 to 23 | four lanes of four words: plugin, feature, step, unused |
| 24 to 26 | the last thing a plugin had done in Discord: plugin, feature, time |

**Lanes** are the threads that work at the same time: 0 is the runtime, 1 Discord's React Native engine, 2 the system features, 3 the Phoenix client. A lane says what runs there now. Calls inside calls: the innermost plugin is there, and the outer one again when it returns. When nothing runs, it is 0.

**Steps:** 1 a plugin's code, 2 hooking a feature into Discord, 3 doing what a plugin asked for.

**A plugin or a feature** is the FNV-1a number (32 bits) of its name in UTF-8, or 0 for none. The next start compares it with the names it knows. There is no text in the note, so nothing of the user can be in it.

## What the next start makes of it

The first rule that fits counts:

1. **Phase is away:** nothing happened. The user closed the app, or the system did while it was in the background.
2. **Memory was short** in the 30 seconds before the last beat: the system closed it. Nobody is blamed.
3. **A lane names a plugin or a feature:** that one, for sure in the sense that it was running. Lane 1, 2, 3, then 0: what touches Discord comes first.
4. **A plugin was switched on** in the minute before, or this was the first minute of its first start: that one, maybe.
5. **A plugin had something done in Discord** in the last 3 seconds: that one, maybe.
6. **Nothing is known.** It can be Discord's own crash. No plugin is blamed, and the older protection (`Loader/Recovery.h`) decides whether a whole part of Cinder is left out for a while.

If one of 3 to 5 fits, the older protection doesn't count this crash.

## What is left out

- **First time:** the plugin or the feature is off for one start. Then it is tried again.
- **Second time:** it stays off until the user switches it on again. For a feature, also until there is a new version of Cinder or Discord.
- After five good starts (at least a minute, closed normally) with the plugin on, the first time is forgotten.
- The user's own setting of a plugin isn't changed.

"Reset Cinder" in the settings forgets all of this, also what the older protection has counted.

The settings say what is off and why. "Discord closed while this plugin was running" is what rule 3 knows. For rules 4 and 5 it says "may have". One button tries everything again.

A plugin that protects something (AnonymiseFileNames, SilentTyping, NoTrack) is left out like any other, but what it protects isn’t sent meanwhile (in Phoenix on iOS only messages and their files are held back). See “Answers after a failure or a timeout” in [host-contract.md](host-contract.md).
