// Rows of a server's channels. Question: [channelId, name]. Answer: the new name, as text in parts.
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

const VOICE = 1, TEXT = 2;   // __native.channelListRows: which rows take a name from plugins

export default host => ({
    ...drawn(host, (channelId, name) => parts(host.cinder("channelListName", channelId, name)), plugins => plugins.some(p => typeof p.channelListName === "function"), () => null),
    native: { channelListRows: () => host.state() === "yes" ? VOICE | TEXT : 0 },
});
