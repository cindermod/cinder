// Elements above the account panel. Phones have none: the You tab, or above the tab bar. One place, "above" (lib/slot.js).
import { slot } from "./lib/slot.js";

export default slot(name => name === "accountpanel-above" ? "above" : undefined);
