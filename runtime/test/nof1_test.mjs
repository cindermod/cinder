// Exercise the shortcut and link dispatchers with a fake host. No key is sent or link opened.
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let enabled = false;
const keys = [];
const C = bootCinder({
    pluginEnabled: () => enabled, now: () => 1000,
    keyWant: (vk, mods, on) => keys.push([vk, mods, on]),
    keyPressedWithin: () => true, // A deliberate click just after pressing F1.
});
const { default: plugin } = await bundle("plugins/noF1/index.ts");
C.sync();
check("no shortcut while disabled", keys, []);
enabled = true;
C.sync();
ok("NoF1 started", plugin.started);
check("register F1 alone with no modifier flags", keys, [[112, 0, true]]);
for (const repeat of ["0", "1"])
    check("F1 never asks Phoenix for another action", C.keyDown("112", "0", repeat), "");
for (const url of ["https://support.discord.com", "https://HELP.discord.com/article", "https://support.discord.com?x=1", "https://help.discord.com/#account", "https://discord.com/channels/@me"])
    check("a click still works just after F1 " + url, C.openLink(url), "");
C.sync();
check("no duplicate registration", keys.length, 1);
enabled = false;
C.sync();
check("switching off releases F1", keys.splice(0), [[112, 0, true], [112, 0, false]]);
check("no help link filter after stop", C.openLink("https://support.discord.com/hc/en-us"), "");
enabled = true;
C.sync();
check("another start registers once", keys, [[112, 0, true]]);
done();
