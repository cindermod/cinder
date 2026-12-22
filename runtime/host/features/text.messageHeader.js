// Text after the time of a message. Question: [message]. Answer: text in parts (lib/text.js).
// message: as Discord's API writes it, with at least id, channel_id, guild_id and author. Only the fields of
// the shape "message" in gateway.json.
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

const adds = C => C.decorationsFactories.size > 0 || C.plugins.some(p => p.started && typeof p.renderMessageDecoration === "function");

export default host => drawn(host, message => parts(host.cinder("messageDecoration", JSON.stringify(message))), () => adds(globalThis.__cinder), message => message.author?.id);
