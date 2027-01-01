// The themes that come with Cinder (runtime/themes) and are ready on the Themes page: read as Cinder reads
// them (website/components/themeFile.mjs, which theme_cases.json holds to ui/themes.cpp), everything in them counts and can be
// read. Also: they are in Cinder's library, and none is on by itself.
import fs from "node:fs";
import path from "node:path";
import { R, done, ok } from "./harness.mjs";

const { BASES, readTheme, toHex } = await import("../../website/components/themeFile.mjs");
const { fromCode } = await import("../../website/docs/themes.mjs");
const read = file => fs.readFileSync(path.join(R, file), "utf8").replaceAll("\r", "");
const cpp = read("ui/themes.cpp"), WEBSITE = "../website/docs/themes";
// (By name: test/defaults_test.mjs looks whether one is missing here.)
const files = ["clear-contrast", "coal", "coffee-break", "ember-line", "moss-path", "night-harbour", "old-terminal", "paper-garden", "plum-evening", "quiet-lavender", "rainy-window", "red-desert"].map(n => `themes/${n}.json`);
const known = JSON.parse(read(`${WEBSITE}/names.json`)).groups.flatMap(g => g.names);

// Discord's names: those that the website explains, with their colours, and those that Cinder itself knows of. Whether Discord
// has all of them on a new build says the Themes page ("unknown colour names").
const OURS = Object.keys(JSON.parse(read("themes/coal.json")).themes[0].colors).filter(n => n !== "brand");
const code = fromCode(cpp), tokens = {};
for (const n of [...OURS, "border-normal", "border-subtle", "border-strong", ...Object.values(code.aliases).flat()]) tokens[n] = "#010203ff";
for (const { name, dark } of known) tokens[name] = dark.padEnd(9, "f");
Object.assign(tokens, { "text-brand": "#94a8ffff", "icon-brand": "#94a8ffff", "control-brand-foreground": "#8ca0fdff" });
const names = { ...code, tokens };

const parts = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const light = hex => parts(hex).map(c => c / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
const over = (top, under, part) => "#" + parts(top).map((c, i) => Math.round(c * part + parts(under)[i] * (1 - part)).toString(16).padStart(2, "0")).join("");

const titles = new Set(), base = new Set();
for (const file of files) {
    const t = readTheme(read(file), "json", names), name = path.basename(file);
    ok(`${name}: all of it counts, and it says what it is`, t.name && t.author === "Cinder" && /^[A-Z].{10,70}\.$/.test(t.description) && !t.unknown.length && !t.wrong.length,
        JSON.stringify([t.name, t.author, t.description, t.unknown, t.wrong]));
    ok(`${name}: a name of its own, in small letters`, !titles.has(t.name) && !base.has(name) && /^[a-z]+(-[a-z]+)*\.json$/.test(name));
    titles.add(t.name);
    base.add(name);
    t.over.slice(0, 2).forEach((map, b) => {
        if (!map.size) return;
        const of = n => map.has(n) ? toHex(map.get(n)) : known.find(k => k.name === n)?.[b ? "light" : "dark"];
        const low = [], see = (what, front, back, least) => { const c = contrast(front, back); if (!(c >= least)) low.push(`${what} ${c.toFixed(2)}`); };
        for (const back of ["app-frame-background", "chat-background", "background-base-lowest", "background-base-lower", "background-surface-high", "background-surface-higher", "background-surface-highest"])
            for (const [front, least] of [["text-default", 4.5], ["text-strong", 4.5], ["text-subtle", 4.5], ["text-muted", 4.5], ["text-link", 4.5], ["text-brand", 4.5], ["icon-brand", 3], ["control-brand-foreground", 3]])
                see(`${front} on ${back}`, of(front), of(back), least);
        see("white on a button", "#ffffff", of("background-brand"), 4.5);
        see("a mention", of("mention-foreground"), over(of("background-brand"), of("chat-background"), 0x3d / 255), 4.5);
        ok(`${name}, ${BASES[b]}: easy to read`, !low.length, low.join(", "));
    });
}

// The guide lists them, each by what it has colours for.
const guide = read("../website/docs/pages/themes.md");
const line = start => guide.split("\n").find(l => l.startsWith(`- **${start}`)) ?? "";
for (const file of files) {
    const t = readTheme(read(file), "json", names), [dark, bright] = [t.over[0].size > 0, t.over[1].size > 0];
    ok(`the guide names ${t.name}`, line(dark && bright ? "For the dark and the light" : dark ? "Only for Discord's dark" : "Only for Discord's light").includes(t.name));
}
ok("there are twelve", files.length === 12 && guide.includes("there are twelve"), String(files.length));

ok("the library gets them", /\(os\.path\.join\(root, "themes"\)\)/.test(read("tools/embed_js.py")));
done();
