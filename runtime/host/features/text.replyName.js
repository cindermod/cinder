// The name in the line above a reply. Question: [answered, name, reply]:
//   answered  the message that was answered: { id, channel_id, guild_id, author: { id } }. A row has no more of it.
//   name      its author, as Discord shows it there (with "@" if the reply mentions them)
//   reply     { id }
// Answer: the new name, as text in parts.
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

const names = C => C.plugins.some(p => p.started && typeof p.messageReplyName === "function");

export default host => drawn(host, (answered, name, reply) => parts(host.cinder("messageReplyName", JSON.stringify(answered), name, JSON.stringify(reply))), () => names(globalThis.__cinder), answered => answered.author?.id);
