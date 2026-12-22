// What the host Cinder runs in can do (docs/host-contract.md), for the few plugins that ask:
//   import { hostHas } from "cinder/host";
//   if (hostHas("menu.message")) { ... }
// hostHas(feature): true when the host has it ("yes"), or will once Discord has loaded that part
// ("starting"). hostState(feature): "yes", "starting", "no" or "missing". hostPlatform(): windows,
// macos, linux, ios or android. hostInfo(): the host's own answer (null on a desktop core from before
// hostInfo). Most plugins never need these: a call to a function the host lacks does nothing, and
// the plugin's settings page says what is missing (js/cinder.js "the host").
const host = () => globalThis.__cinder.host;
export const hostHas = feature => host().has(feature);
export const hostState = feature => host().state(feature);
export const hostPlatform = () => host().platform();
export const hostInfo = () => host().info();
