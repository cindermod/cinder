// What the host Cinder runs in can do, for the few plugins that ask:
//   import { hostHas } from "cinder/host";
//   if (hostHas("menu.message")) { ... }
// hostHas(feature): true when the host has it ("yes"), or will once Discord has loaded that part
// ("starting"). hostState(feature): "yes", "starting", "no" or "missing". hostPlatform(): windows,
// macos, linux, ios or android. hostInfo(): the host's own answer (null on a desktop core from before
// hostInfo). Most plugins never need these: a call to a function the host lacks does nothing, and
// the plugin's settings page says what is missing (js/cinder.js "the host").
const host = () => globalThis.__cinder.host;
export const hostHas = feature => host().has(feature);
// hostWorks(feature): hostHas, and on every desktop also what Cinder's hooks came to on this Discord. For something that
// is drawn in one of two places: on Windows and macOS hostHas is true for a place that this Discord doesn't let Cinder in.
export const hostWorks = feature => host().works(feature);
export const hostState = feature => host().state(feature);
export const hostPlatform = () => host().platform();
export const hostInfo = () => host().info();
