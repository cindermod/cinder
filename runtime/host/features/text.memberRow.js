// Rows of a server's member list. Two questions:
//   ["text", guildId, userId, isOwner]   text after the name, in parts (lib/text.js)
//   ["crown", guildId]                   the id of the owner, whose crown is always shown; only while a plugin wants it
import { decorates } from "./lib/decorators.js";
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

// As on desktop, where ui/member_row.cpp asks whether this plugin is on.
const crown = plugins => plugins.some(p => p.name === "ForceOwnerCrown");

export default host => drawn(host, (what, guildId, userId, isOwner) => {
    if (what === "text") return parts(host.cinder("memberDecoration", guildId, userId, isOwner ? "1" : "0"));
    return crown(globalThis.__cinder.plugins.filter(p => p.started)) && host.cinder("guildOwner", guildId) || null;
}, plugins => {
    const kinds = [decorates(plugins, "guilds") && "text", crown(plugins) && "crown"].filter(Boolean);
    return kinds.length > 0 && kinds;
}, (what, guildId, userId) => userId);
