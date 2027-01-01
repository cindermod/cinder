// Exercise the real plugin definitions on simulated desktops. Only the plugin switches
// and their settings pages run here. The native controls still need desktop tests.
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const names = ["BetterUploadButton", "DontRoundMyTimestamps", "ForceOwnerCrown"];
const features = ["hook.BetterUploadButton", "hook.DontRoundMyTimestamps", "text.memberRow"];

async function desktop(platform) {
    const saved = new Map();
    const writes = [];
    let info;
    const C = bootCinder({
        now: () => 1000,
        hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64", ...info }),
        pluginEnabled: (name, fallback) => saved.get(name) ?? fallback,
        settingGet: (name, key) => key === "enabled" && saved.has(name) ? String(saved.get(name)) : undefined,
        settingSet: (name, key) => writes.push([name, key]),
    });
    const plugins = (await bundle([
        "plugins/betterUploadButton/index.ts",
        "plugins/dontRoundMyTimestamps/index.ts",
        "plugins/forceOwnerCrown/index.ts",
    ])).map(m => m.default);
    check(platform + ": names used by the desktop switches", plugins.map(p => p.name), names);
    C.sync();
    check(platform + ": no switch is on by default", plugins.map(p => !!p.started), [false, false, false]);
    for (const name of names) saved.set(name, true);
    const index = json => Object.fromEntries(JSON.parse(json).map(p => [p.name, p]));
    function inspect(states, off) {
        info = { states, off };
        const notice = index(C.hostReady());
        C.sync();
        const page = index(C.describe());
        return { notice, page, running: plugins.map(p => !!p.started) };
    }
    return { inspect, saved, plugins, writes, host: C.host };
}

const yes = Object.fromEntries(features.map(f => [f, "yes"]));
const linux = await desktop("linux");
check("the upload button names its own capability", linux.plugins[0].requires, ["hook.BetterUploadButton"]);
check("the timestamp choice is round down", linux.plugins[1].choices, { "time.rounding": "down" });
check("all three are available on a supporting host", linux.inspect(yes).running, [true, true, true]);
for (const [i, name] of names.entries()) {
    const { notice, page, running } = linux.inspect({ ...yes, [features[i]]: "no" });
    check(name + ": losing one capability stops just its plugin", running, names.map(n => n !== name));
    check(name + ": the missing feature affects one card", Object.keys(notice), [name]);
    check(name + ": the summary identifies the unavailable plugin", linux.host.absentWanted().map(p => [p.name, p.yet]), [[name, true]]);
    ok(name + ": its page explains the unavailable switch", notice[name]?.off && page[name].unusable && page[name].off === notice[name].off);
    check(name + ": the saved choice still applies on return", linux.inspect(yes).running, [true, true, true]);
}
linux.saved.set("ForceOwnerCrown", false);
const disabled = linux.inspect({ ...yes, "text.memberRow": "missing" });
check("an unused plugin has no reminder", [disabled.notice.ForceOwnerCrown.on, linux.host.absentWanted()], [false, []]);
check("an unavailable feature coming back leaves a disabled plugin off", linux.inspect(yes).running, [true, true, false]);
check("Linux never rewrites a setting", linux.writes, []);

const windows = await desktop("windows");
const lost = windows.inspect(Object.fromEntries(features.map(f => [f, "missing"])));
check("a missing capability report alone keeps the Windows switches", lost.running, [true, true, true]);
for (const name of names)
    ok(name + ": Windows shows a note and keeps the switch", lost.notice[name]?.note && !lost.page[name].unusable);
const stopped = windows.inspect(yes, { plugins: { BetterUploadButton: "File picker unavailable" } });
check("an explicit compatibility block overrides the saved switch", stopped.running, [false, true, true]);
ok("the disabled switch says why", stopped.page.BetterUploadButton.off?.includes("File picker unavailable"));
check("a compatibility block has its own reminder", windows.host.offWanted().map(p => p.name), ["BetterUploadButton"]);
check("the block ending restores the choice", windows.inspect(yes).running, [true, true, true]);
check("Windows never rewrites a setting", windows.writes, []);
done();
