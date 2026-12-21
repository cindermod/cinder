// The typing text. Two questions, each with a new text (in parts) as the answer:
//   ["several"]      Discord says "Several people are typing..."
//   ["some", text]   it names them; text is Discord's own line
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

export default host => drawn(host, (what, text) => parts(what === "several" ? host.cinder("typingSeveral") : host.cinder("typingDecorate", text)));
