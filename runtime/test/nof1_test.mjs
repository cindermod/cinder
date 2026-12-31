// Only decide whether to follow a link. The test never opens a browser.
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let recent = false;
const asked = [];
const C = bootCinder({
    pluginEnabled: () => true, now: () => 1000,
    keyPressedWithin: (key, ms) => { asked.push([key, ms]); return recent; },
});
const { default: plugin } = await bundle("plugins/noF1/index.ts");
C.sync();
ok("NoF1 started", plugin.started);
check("ordinary Help click still works", C.openLink("https://support.discord.com/hc/en-us"), "");
check("check the F1 key within the shortcut window", asked.splice(0), [[112, 1500]]);
recent = true;
for (const link of ["https://support.discord.com", "https://HELP.discord.com/article", "https://support.discord.com?x=1", "https://help.discord.com/#account"])
    check("F1 skips the help link " + link, C.openLink(link), "CANCEL");
asked.length = 0;
for (const link of ["https://discord.com/channels/@me", "https://support.discord.com.example.com/", "https://example.com/help.discord.com"])
    check("an unrelated link still works " + link, C.openLink(link), "");
check("only help links need the key state", asked, []);
recent = false;
check("Help works again after the key window", C.openLink("https://help.discord.com/"), "");
done();
