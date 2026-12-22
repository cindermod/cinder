// Rows of the private chats. Question: [channelId, userId], userId "" for a group. Answer: text after the name, in parts.
import { decorates } from "./lib/decorators.js";
import { drawn } from "./lib/drawn.js";
import { parts } from "./lib/text.js";

export default host => drawn(host, (channelId, userId) => parts(host.cinder("dmDecoration", channelId, userId ?? "")), plugins => decorates(plugins, "dms"), (channelId, userId) => userId ?? null);
