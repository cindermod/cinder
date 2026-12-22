// The colour of a name that Discord draws without its role's. Question: [kind, guildId, userId, name]:
//   "voice"       somebody in a voice channel
//   "mention"     "@name" in a message; name without the @
//   "typing"      one of the names in the typing text
//   "roleHeader"  the title of a group in the member list: only guildId and name
// Answer: "#rrggbb".
import { drawn } from "./lib/drawn.js";

export default host => drawn(host, (kind, guildId, userId, name) => {
    const color = host.cinder("userColor", kind, guildId ?? "", userId ?? "", name ?? "");
    return color ? `#${Number(color).toString(16).padStart(6, "0")}` : null;
}, plugins => plugins.some(p => typeof p.userColor === "function"), (kind, guildId, userId) => !userId ? undefined : kind === "typing" ? [userId, "typing"] : userId);
