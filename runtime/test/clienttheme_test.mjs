// Node test: ClientTheme. Every grey token of the dark theme keeps its lightness relative to the
// chat background and takes the chosen colour's hue and saturation (Vencord's neutral variables);
// colours, see-through, white and black tokens stay. The light theme gets the same from its own
// colours, white included. Start applies, a new colour applies again, stop clears; it waits for
// Cinder's themes when they aren't ready, and adds light once Phoenix's light table is read.
// The contrast warning follows the theme on screen, as Vencord's.
// Run: node runtime/test/clienttheme_test.mjs (needs npm install in runtime/tools).
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./quickjs_env.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-clienttheme-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin, tint, hexToHSL, hslToRGB, contrastWarning, settings } from ${JSON.stringify(path.join(R, "plugins/clientTheme/index.tsx"))};\nexport { renderAll } from "cinder/ui";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

// Phoenix's dark theme, a few tokens (sorted, as Phoenix's table).
const names = ["background-base-low", "background-base-lower", "background-base-lowest", "brand-500", "overlay", "text-default", "text-strong", "black"];
const dark = [0x36373eff, 0x323339ff, 0x2c2d32ff, 0x5865f2ff, 0x00000000, 0xdbdee1ff, 0xffffffff, 0x000000ff];
const light = [0xf2f3f5ff, 0xffffffff, 0xe3e5e8ff, 0x5865f2ff, 0x00000000, 0x313338ff, 0x060607ff, 0x000000ff];
const darker = [0x202024ff, 0x1a1a1eff, 0x121214ff, 0x5865f2ff, 0x00000000, 0xdbdee1ff, 0xffffffff, 0x000000ff];
const stored = new Map(), sets = [], slots = new Map();
let tokensReady = true, lightReady = true, now = 1000;
globalThis.__native = new Proxy({
    uiSet: (name, value) => slots.set(name, value),
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    themeTokens: () => tokensReady ? JSON.stringify({ names, dark, ...(lightReady ? { light, darker, current: "dark" } : {}) }) : "",
    themePluginColors: (plugin, json) => { const j = JSON.parse(json); sets.push([plugin, j]); return Object.keys(j.dark ?? {}).length + Object.keys(j.light ?? {}).length; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, tint, hexToHSL, hslToRGB, contrastWarning, settings, renderAll } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const hex = v => "#" + (v >>> 0).toString(16).padStart(8, "0");
const lightness = v => hexToHSL((v >>> 8).toString(16).padStart(6, "0")).lightness;

check("hsl round trip", hslToRGB(...Object.values(hexToHSL("3a483d"))), [0x3a, 0x48, 0x3d]);
const t = tint("2d2f47", names, dark);
check("only grey, opaque, not white or black tokens", Object.keys(t), ["background-base-low", "background-base-lower", "background-base-lowest", "text-default"]);
check("the chat background becomes the colour", hex(t["background-base-lower"]), "#2d2f47ff");
const h = hexToHSL("2d2f47");
const sameTint = v => { const x = hexToHSL((v >>> 8).toString(16).padStart(6, "0")); return Math.abs(x.hue - h.hue) < 3 && Math.abs(x.saturation - h.saturation) < 4; };
check("the others take its hue and saturation", ["background-base-low", "background-base-lowest", "text-default"].map(k => sameTint(t[k])), [true, true, true]);
const off = k => Math.round(lightness(t[k]) - lightness(t["background-base-lower"]));
const was = k => Math.round(lightness(dark[names.indexOf(k)]) - lightness(dark[1]));
check("and keep their lightness relative to the background", ["background-base-low", "background-base-lowest", "text-default"].map(off), ["background-base-low", "background-base-lowest", "text-default"].map(was));
check("alpha kept", t["text-default"] & 255, 255);
check("a bad colour falls back to Vencord's default", hex(tint("zzz", names, dark)["background-base-lower"]), "#313338ff");

// The light theme: white backgrounds and dark text are tinted too, relative to its own background.
const tl = tint("e8e4f4", names, light, true);
check("light: greys of every lightness, colours and see-through left", Object.keys(tl), ["background-base-low", "background-base-lower", "background-base-lowest", "text-default", "text-strong", "black"]);
check("light: its white background becomes the colour", hex(tl["background-base-lower"]), "#e8e4f4ff");
const offL = k => Math.round(lightness(tl[k]) - lightness(tl["background-base-lower"]));
const wasL = k => Math.round(lightness(light[names.indexOf(k)]) - lightness(light[1]));
check("light: lightness kept relative to the background", ["background-base-low", "background-base-lowest", "text-default"].map(offL), ["background-base-low", "background-base-lowest", "text-default"].map(wasL));

check("warning, dark theme: too light a colour", [contrastWarning("313338", "dark"), contrastWarning("88aab3", "dark"), contrastWarning("88aab3", "midnight")], [false, true, true]);
check("warning, light theme: too dark or too light", [contrastWarning("313338", "light"), contrastWarning("d3c77d", "light"), contrastWarning("ffffff", "light")], [true, false, true]);

// ---- the plugin
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" } } }));
Plugin.start();
check("start: the default colour applied", [sets.at(-1)?.[0], hex(sets.at(-1)?.[1].dark["background-base-lower"] ?? 0)], ["ClientTheme", "#313338ff"]);
check("start: the light theme too", hex(sets.at(-1)?.[1].light["background-base-lower"] ?? 0), "#313338ff");
{   // Vencord has one base for all dark themes: the darker theme's surfaces are darker than the colour, by what they are darker than the dark theme's.
    const { dark: d = {}, darker: dd = {} } = sets.at(-1)[1];
    const below = (k, from, own) => Math.round(lightness(own[names.indexOf(k)]) - lightness(from[1]));
    const greys = ["background-base-low", "background-base-lower", "background-base-lowest", "text-default"];
    check("start: the darker theme has its own shades", greys.map(k => Math.round(lightness(dd[k] ?? 0) - lightness(d["background-base-lower"]))), greys.map(k => below(k, dark, darker)));
}
settings.store.color = "1c1c28";
check("a new colour applies again", hex(sets.at(-1)[1].dark["background-base-lower"]), "#1c1c28ff");
Plugin.stop();
check("stop clears the plugin's colours", sets.at(-1), ["ClientTheme", {}]);
const before = sets.length;
settings.store.color = "402d2d";
check("stopped: a colour change applies nothing", sets.length, before);

tokensReady = false;
Plugin.start();
check("themes not ready: nothing yet", sets.length, before);
tokensReady = true;
now += 2100; C.tick?.();
await new Promise(r => setImmediate(r));
check("then applied once they are", hex(sets.at(-1)?.[1]?.dark?.["background-base-lower"] ?? 0), "#402d2dff");
Plugin.stop();

// Phoenix's light table not read yet: dark now, light added on a later try.
lightReady = false;
Plugin.start();
check("light not read yet: dark applied, light empty", [hex(sets.at(-1)[1].dark["background-base-lower"]), sets.at(-1)[1].light], ["#402d2dff", {}]);
lightReady = true;
now += 2100; C.tick?.();
await new Promise(r => setImmediate(r));
check("then light added", hex(sets.at(-1)[1].light?.["background-base-lower"] ?? 0), "#402d2dff");
const after = sets.length;
now += 2100; C.tick?.();
await new Promise(r => setImmediate(r));
check("and no more retries after that", sets.length, after);
Plugin.stop();

// Picker and Reset are separate settings slots. Reset also replaces a half-typed value
// when the stored color already equals the default.
{
    const input = () => {
        const tree = C.withHooks("theme-picker", () => C.h(settings.def.picker.component, {}));
        const find = node => {
            if (Array.isArray(node)) return node.map(find).find(Boolean);
            if (node?.type === "input") return node.props;
            return node?.props && find(node.props.children);
        };
        return find(tree);
    };
    const reset = () => C.h(settings.def.resetColor.component, {}).props.onClick();
    const type = (field, value) => field.onChange({ currentTarget: { value } });
    type(input(), "aabbcc");
    const previous = input();
    check("typed color is kept", [previous.value, settings.store.color], ["aabbcc", "aabbcc"]);
    reset();
    type(previous, "112233");
    check("reset discards late edits to the old field", [input().value, settings.store.color, input().inputRevision !== previous.inputRevision],
        ["313338", "313338", true]);
    type(input(), "abc");
    check("partial draft stays editable", [input().value, settings.store.color], ["abc", "313338"]);
    reset();
    check("reset clears a partial draft too", input().value, "313338");
    C.dropHookScope("theme-picker");
}

// Check the layout Phoenix receives. Inline labels in a row run into one another.
{
    const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
    const panel = () => {
        renderAll();
        return nodes(JSON.parse(slots.get("setting:ClientTheme:picker")));
    };
    const warning = tree => tree.find(t => t.c?.some(k => k.s === "Your theme won't look good!"));
    C.settingsExpanded("ClientTheme", true);
    check("default dark preset has no warning", !!warning(panel()), false);
    settings.store.color = "b6908f";
    const note = warning(panel());
    check("warning keeps the heading and explanation on separate lines", note?.dir, "col");
    check("both lines remain visible", note?.c.map(k => k.s),
        ["Your theme won't look good!", "> Selected color won't contrast well with text"]);
    C.h(settings.def.resetColor.component, {}).props.onClick();
    const reset = panel();
    check("reset removes the warning and restores the displayed value",
        [!!warning(reset), reset.find(t => t.field === "setting:ClientTheme:picker:theme-color")?.v], [false, "313338"]);
    C.settingsExpanded("ClientTheme", false);
}

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
