// Text below Discord's settings. One place, "footer" (lib/slot.js).
import { slot } from "./lib/slot.js";

export default slot(name => name === "settings-footer" ? "footer" : undefined);
