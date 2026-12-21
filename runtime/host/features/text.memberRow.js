// Rows of a server's member list. Two questions:
//   ["text", guildId, userId, isOwner]   text after the name, in parts (lib/text.js)
//   ["crown", guildId]                   the id of the owner, whose crown is always shown; only while a plugin wants it
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

export default host => drawn(host, (what, guildId, userId, isOwner) => {
    if (what === "text") return parts(host.cinder("memberDecoration", guildId, userId, isOwner ? "1" : "0"));
    // As on desktop, where ui/member_row.cpp asks whether this plugin is on.
    const wanted = globalThis.__cinder.plugins.some(p => p.name === "ForceOwnerCrown" && p.started);
    return wanted && host.cinder("guildOwner", guildId) || null;
});
