// The typing text. Two questions, each with a new text (in parts) as the answer:
//   ["several", who]   Discord says "Several people are typing...". who: anything that is another one when
//                      other people type, so that a plugin is asked again. It isn't given to the plugin.
//   ["some", name]     it names them; name is one of the names, as Discord shows it
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

export default host => drawn(host, (what, text) => parts(what === "several" ? host.cinder("typingSeveral") : host.cinder("typingDecorate", text)), plugins => {
    const has = name => plugins.some(p => typeof p[name] === "function");
    const kinds = [has("typingSeveralText") && "several", has("typingDecorate") && "some"].filter(Boolean);
    return kinds.length > 0 && kinds;
});
