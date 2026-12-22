// Entries in the menu of a channel, a category, a thread or a group. target: { channelId, kind }.
import { menu, nav } from "./lib/menu.js";

const NAV = { channel: "channel-context", thread: "thread-context", group: "gdm-context" };
export default menu(({ channelId, kind }) => [nav(NAV[kind], channelId)]);
