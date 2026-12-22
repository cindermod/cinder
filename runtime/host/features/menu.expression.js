// Entries in the menu of an emoji. target: { emojiId, animated }; emojiId is "0" for a standard emoji.
// The runtime describes no stickers yet, on no platform.
import { menu, nav } from "./lib/menu.js";

export default menu(({ emojiId, animated }) => [nav("expression-picker", emojiId, animated ? "1" : "0")]);
