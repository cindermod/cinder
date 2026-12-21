// Elements below a message ("message:<id>") or above its text ("message-top:<id>"), for the newest messages
// of the open channel. The client gets "<id>" or "top:<id>" (lib/slot.js).
import { slot } from "./lib/slot.js";

export default host => ({
    ...slot(name => /^message:/.test(name) ? name.slice(8) : /^message-top:/.test(name) ? `top:${name.slice(12)}` : undefined)(host),
    native: { messageTopSlot: () => host.state() === "yes" },
});
