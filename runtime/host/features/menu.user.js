// Entries in the menu of a user. target: { userId, guildId?, profile }. profile: the menu is the "..." of
// their profile, which Vencord has as a menu of its own; on a phone it is both.
import { menu, nav } from "./lib/menu.js";

export default menu(({ userId, guildId, profile }) => [
    nav("user-context", userId, guildId),
    ...profile ? [nav("user-profile-actions", userId, guildId)] : [],
]);
