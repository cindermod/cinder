// The platform's main shortcut key: Cmd on macOS, Ctrl everywhere else. Vencord plugins check
// e.ctrlKey, which on a Mac is the wrong key (Ctrl+click there is a right click):
//   import { primaryKey } from "cinder/keys";
//   if (!primaryKey(e)) return;
// In a plugin's keybinds, { key: "ArrowUp", primary: true } means the same key (js/cinder.js).
import { IS_MAC } from "@utils/constants";

// True when the event has the main shortcut key held.
export const primaryKey = e => !!(IS_MAC ? e?.metaKey : e?.ctrlKey);
// Its name, for settings and descriptions.
export const PRIMARY_KEY = IS_MAC ? "Cmd" : "Ctrl";
