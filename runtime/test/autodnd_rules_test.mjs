// Node test: AutoDNDWhilePlaying's "Game rules" on its settings page: opened, searched, changed and reset with clicks.
// (What the rules do: autodndwhileplaying_test.mjs.)
// Run: node runtime/test/autodnd_rules_test.mjs
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map(), slots = new Map();
let gen = 0, clock = 1000;
const C = bootCinder({
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : stored.get(`${p}.${k}`),
    settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); gen++; return true; }, settingsGen: () => gen,
    now: () => clock, pluginEnabled: () => true, uiSet: (slot, json) => { slots.set(slot, json); },
    rest: id => { setImmediate(() => globalThis.__cinderRestDone(id, "200", "{}", "")); return true; },   // no status is known: none is changed
});
const { default: Plugin } = await bundle("plugins/autoDndWhilePlaying/index.tsx", { imports: BOOT_IMPORTS });
C.sync();
const S = Plugin.settings.store, SLOT = "setting:AutoDNDWhilePlaying:gameRules";
const settle = async () => { for (let i = 0; i < 30; i++) { clock += 50; C.tick(); await new Promise(setImmediate); } };
const page = () => JSON.parse(slots.get(SLOT) || "null");
const all = (n, out = []) => { if (n) { out.push(n); (n.c ?? []).forEach(c => all(c, out)); } return out; };
const textOf = n => all(n).map(x => x.s ?? "").join("");
const shows = text => textOf(page()).includes(text);
// Clicks the innermost thing with a click whose text is this (the nth of them).
const click = async (text, nth = 0) => {
    const found = all(page()).filter(n => n.click && textOf(n) === text)[nth];
    ok(`"${text}" can be clicked`, !!found);
    if (found) C.uiClick(found.click, 0);
    await settle();
};
const rules = () => JSON.parse(stored.get("AutoDNDWhilePlaying.gameRules") ?? "{}");

C.settingsExpanded("AutoDNDWhilePlaying", true);
await settle();
check("closed at first, as in Vencord", [shows("Game rules"), shows("By default")], [true, false]);
await click("▸ Game rules");
check("open: what it does, and no games yet", [shows("By default, your status is changed for all games."), shows("Play a game while this plugin is on to see it here.")], [true, true]);

C.intercept("send:3", JSON.stringify({ op: 3, d: { status: "online", since: 0, afk: false, activities: [{ type: 0, name: "Zeta", application_id: "2" }, { type: 0, name: "Alpha", application_id: "1" }, { type: 2, name: "Spotify" }] } }));
await settle();
const text = () => textOf(page());
check("the games played are listed by name, what isn't a game is not", [text().indexOf("Alpha") > 0 && text().indexOf("Alpha") < text().indexOf("Zeta"), shows("Spotify")], [true, false]);

await click("Default▾");
await click("Block changes");
check("Alpha is blocked", rules(), { 1: { name: "Alpha", rule: "block" } });
ok("... and shown so", shows("Block changes▾"));
await click("Default▾");
await click("Set status");
check("Zeta too has its rule", rules(), { 1: { name: "Alpha", rule: "block" }, 2: { name: "Zeta", rule: "set" } });
await click("Block changes▾");
await click("Default");
check("Default takes the rule away", rules(), { 2: { name: "Zeta", rule: "set" } });

S.gameRules = { ...rules(), 9: { name: "Imported", rule: "set" } };
await settle();
check("a rule for a game not played here: listed, and it says so", [shows("Imported"), shows("Not played yet. Choose \"Default\" to remove this rule.")], [true, true]);

const search = async value => { C.uiInput(all(page()).find(n => n.t === "input").id, value); await settle(); };
await search("zet");
check("search: only what matches", [shows("Zeta"), shows("Alpha"), shows("Imported")], [true, false, false]);
await search("nothing");
ok("... or that nothing does", shows("No games match \"nothing\""));
await search("");
await click("Reset all");
check("Reset all", [rules(), shows("Imported"), shows("Alpha")], [{}, false, true]);
C.settingsExpanded("AutoDNDWhilePlaying", false);
done();
