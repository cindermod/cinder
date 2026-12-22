// Node test: the platform's main shortcut key (cinder/keys primaryKey, keybinds { primary: true }).
// Cmd on macOS, Ctrl elsewhere. The modifiers core passes in (keyDown mods bit 8, a click's
// "meta") reach the plugin as metaKey; before, metaKey was always false.
// Run: node runtime/test/primarykey_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const plugin = { ts: `import definePlugin from "@utils/types";
import { primaryKey, PRIMARY_KEY } from "cinder/keys";
export const seen: any[] = [];
export const name = PRIMARY_KEY;
export default definePlugin({
    name: "Primary", description: "test", authors: [], enabledByDefault: true,
    keybinds: [{ key: "ArrowUp", primary: true }, { key: "k", meta: true, shift: true }],
    onKeyDown(e) { seen.push(["key", e.key, primaryKey(e), e.metaKey, e.ctrlKey]); },
    onMessageClick(_m, _c, e) { seen.push(["click", primaryKey(e), e.metaKey, e.ctrlKey]); },
});` };

async function boot(platform) {
    const wants = new Map();
    const C = bootCinder({
        now: () => 1000, pluginEnabled: () => true, log: () => { },
        keyWant: (vk, mods, on) => { const k = `${vk}:${mods}`; wants.set(k, (wants.get(k) ?? 0) + (on ? 1 : -1)); },
        ...(platform ? { hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "arm64" }) } : {}),
    });
    const m = await bundle(plugin);
    C.sync();
    return { C, m, live: () => [...wants].filter(([, c]) => c > 0).map(([k]) => k).sort() };
}
const click = (C, keys) => C.messageClick(JSON.stringify({ id: "5", channel_id: "1", author: { id: "2" } }), "2", JSON.stringify(keys));

// ---- Windows (an old core: no hostInfo) ----------------------------------------------------------
{
    const { C, m, live } = await boot();
    check("Windows: primary is Ctrl (mods 1); meta is bit 8", live(), ["38:1", "75:10"]);
    check("Windows: its name", m.name, "Ctrl");
    C.keyDown("38", "1", "0");
    check("Windows: Ctrl+Up is the primary key", m.seen.at(-1), ["key", "ArrowUp", true, false, true]);
    C.keyDown("75", "10", "0");
    check("Windows: the Windows key reaches the plugin as metaKey", m.seen.at(-1), ["key", "K", false, true, false]);
    click(C, { ctrl: true });
    check("Windows: Ctrl+click is the primary key", m.seen.at(-1), ["click", true, false, true]);
    click(C, { meta: true });
    check("Windows: a click with the Windows key: metaKey, not the primary key", m.seen.at(-1), ["click", false, true, false]);
    click(C, {});
    check("Windows: a plain click", m.seen.at(-1), ["click", false, false, false]);
}

// ---- macOS -------------------------------------------------------------------------------------
{
    const { C, m, live } = await boot("macos");
    check("macOS: primary is Cmd (mods 8)", live(), ["38:8", "75:10"]);
    check("macOS: its name", m.name, "Cmd");
    C.keyDown("38", "8", "0");
    check("macOS: Cmd+Up is the primary key", m.seen.at(-1), ["key", "ArrowUp", true, true, false]);
    click(C, { meta: true });
    check("macOS: Cmd+click is the primary key", m.seen.at(-1), ["click", true, true, false]);
    click(C, { ctrl: true });
    check("macOS: Ctrl+click is not", m.seen.at(-1), ["click", false, false, true]);
}

// ---- Linux ---------------------------------------------------------------------------------------
{
    const { live, m } = await boot("linux");
    check("Linux: primary is Ctrl", [live(), m.name], [["38:1", "75:10"], "Ctrl"]);
}

// ---- what the plugins' settings say is the key that works (the reviewer on #307) ------------------------
// QuickReply's description and MessageClickActions' requireModifier name the key from the same
// place its keybinds and primaryKey(e) ask (js/cinder.js primaryIsCmd).
for (const [platform, name, mods] of [["macos", "Cmd", 8], ["windows", "Ctrl", 1], ["linux", "Ctrl", 1]]) {
    const wants = new Map();
    const C = bootCinder({
        now: () => 1000, pluginEnabled: () => true, log: () => { },
        keyWant: (vk, m, on) => { if (on) wants.set(`${vk}:${m}`, true); },
        hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "arm64" }),
    });
    const [{ default: QR }, { default: MCA }] = await bundle(["plugins/quickReply/index.ts", "plugins/messageClickActions/index.ts"]);
    C.sync();
    const said = [QR.description, MCA.settings.def.requireModifier.description];
    check(`${platform}: QuickReply names ${name}`, QR.description, `Reply to (${name} + up/down) and edit (${name} + shift + up/down) messages via keybinds`);
    check(`${platform}: MessageClickActions names ${name}`, MCA.settings.def.requireModifier.description, `Only do double click actions when shift/${name} is held`);
    check(`${platform}: no other key named`, said.some(t => new RegExp(name === "Cmd" ? "ctrl" : "cmd", "i").test(t)), false);
    check(`${platform}: QuickReply's keys are that key (Up, mods ${mods})`, wants.has(`38:${mods}`), true);
}

done();
