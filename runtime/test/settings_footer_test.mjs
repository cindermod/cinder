// Node test: the lines of the Settings plugin under Discord's build line in User Settings (plugins/settings): Cinder's
// version, and the version of the Phoenix it runs in when the host says it (core/phoenix_version.h).
// Run: node runtime/test/settings_footer_test.mjs
import { bootCinder, BOOT_IMPORTS, bundle, check, done } from "./harness.mjs";

// The slot's lines as ui/ui_inject.cpp's footer_lines reads them on Linux, where they are copied with Discord's own.
function lines(n, out = []) {
    let line = "";
    for (const k of n.c ?? []) {
        if (k.t === "text") { line += k.s; continue; }
        if (line) out.push(line);
        line = "";
        lines(k, out);
    }
    if (line) out.push(line);
    return out;
}

async function footer(info) {
    const slots = new Map();
    const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, log: () => { }, uiSet: (slot, json) => slots.set(slot, json),
        ...(info ? { hostInfo: () => JSON.stringify(info) } : {}) });
    const [, { renderAll }] = await bundle(["plugins/settings", "cinder/ui"], { imports: BOOT_IMPORTS });
    C.sync();
    renderAll();
    return JSON.parse(slots.get("settings-footer"));
}

const desktop = { contract: 1, client: "phoenix", arch: "x64" };
for (const platform of ["windows", "linux", "macos"])
    check(`${platform}: Cinder's line, then Phoenix's`, lines(await footer({ ...desktop, platform, clientVersion: "2.0.102170" })),
        ["Cinder 0.0.0-test (test)", "Phoenix 2.0.102170"]);
check("a version that isn't known: no second line", lines(await footer({ ...desktop, platform: "linux" })), ["Cinder 0.0.0-test (test)"]);
check("a core from before hostInfo: no second line", lines(await footer(null)), ["Cinder 0.0.0-test (test)"]);
const drawn = await footer({ ...desktop, platform: "windows", clientVersion: "2.0.102170" });
check("both lines look the same", new Set(drawn.c.map(k => JSON.stringify(k).replace(/"s":"[^"]*"/, ""))).size, 1);
done();
