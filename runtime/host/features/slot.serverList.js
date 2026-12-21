// Elements in the server list: "above" the servers, or "in" front of them (lib/slot.js).
import { slot } from "./lib/slot.js";

export default slot(name => ({ "serverlist-above": "above", "serverlist-in": "in" })[name]);
