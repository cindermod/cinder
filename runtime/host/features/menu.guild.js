// Entries in the menu of a server. target: { guildId }.
import { menu, nav } from "./lib/menu.js";

export default menu(({ guildId }) => [nav("guild-context", guildId)]);
