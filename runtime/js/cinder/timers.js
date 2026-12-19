// Timers for Cinder's shared modules (cinder/*, @api/*, @utils/*). The global setTimeout and
// setInterval belong to the plugin whose code is running and are cleared when it stops (see
// "owners" in js/cinder.js). A shared module's timer is not any plugin's, even when a plugin's call
// first starts it (a store's debounce, a save, a poll), so shared modules import these instead:
//     import { setTimeout, clearTimeout } from "cinder/timers";
// Plugins keep using the globals.
const T = globalThis.__cinder.timers;
export const { setTimeout, setInterval, clearTimeout, clearInterval } = T;
