// The author's name on a message. Question: [message, name], message as in text.messageHeader.js and name as
// Discord shows it. Answer: the new name, as text in parts.
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

const names = C => C.plugins.some(p => p.started && typeof p.messageAuthorName === "function");

export default host => drawn(host, (message, name) => parts(host.cinder("messageAuthorName", JSON.stringify(message), name)), () => names(globalThis.__cinder), message => message.author?.id);
