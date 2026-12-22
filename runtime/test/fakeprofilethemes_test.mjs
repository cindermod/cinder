// Node test: FakeProfileThemes. Colours hidden in a bio as 3y3 theme that profile, never your own; the
// settings make the text to put in your bio, from typed or picked colours, with a preview.
// Run: node runtime/test/fakeprofilethemes_test.mjs (needs npm ci in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map(), copies = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, copy: t => { copies.push(t); return true; }, toast: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
});
const [{ default: Plugin }, { renderAll }] = await bundle(["plugins/fakeProfileThemes", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me", global_name: "Me", avatar: "abc" }, guilds: [] } }));

// Vencord's own encoding: " " and "[#pppppp,#aaaaaa]" in Unicode tag characters.
const secret = text => " " + [...text].map(c => String.fromCodePoint(c.codePointAt(0) + 0xe0000)).join("");
const profile = (id, bio, o = {}) => ({ user: { id }, user_profile: { bio, theme_colors: null }, premium_type: 0, ...o });
const seen = body => { const r = C.http("res:GET /users/:id/profile", "/users/2/profile", 200, JSON.stringify(body)); return r ? JSON.parse(r) : null; };

const themed = seen(profile("2", "hi" + secret("[#ff0000,#00ff00]")));
check("a bio with colours themes the profile", [themed.user_profile.theme_colors, themed.premium_type], [[0xff0000, 0x00ff00], 2]);
check("a plain bio is left alone", seen(profile("2", "hi")), null);
check("your own profile is left alone", seen(profile("1", "hi" + secret("[#123456,#654321]"))), null);

// ---- the settings
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); renderAll(); };
const tree = () => JSON.parse(uiSlots.get("setting:FakeProfileThemes:colors") || "null");
const inputs = () => nodes(tree()).filter(x => x.t === "input");
const copy = async () => { copies.length = 0; C.uiClick(nodes(tree()).find(x => x.click && text(x).trim() === "Copy 3y3").click, 0); await settle(); return copies[0]; };
const has = colour => JSON.stringify(tree()).includes(JSON.stringify(C.parseColor(colour)));
C.settingsExpanded("FakeProfileThemes", true); await settle();

check("starts with the colours your bio has", inputs().map(i => i.v), ["#123456", "#654321"]);
check("copies them", await copy(), secret("[#123456,#654321]"));
check("preview: your name", text(tree()).includes("Me"), true);
C.uiInput(inputs()[0].id, "#00ff0"); await settle();
check("half a colour: says so, no preview, nothing copied", [text(tree()).includes("Enter both colors"), text(tree()).includes("About me"), await copy()], [true, false, undefined]);
C.uiInput(inputs()[0].id, "00FF00"); await settle();
check("typed without #: in the preview", [text(tree()).includes("About me"), has("#006600"), await copy()], [true, true, secret("[#00ff00,#654321]")]);
// Two rows of ten under each field: the second swatch of the accent colour is Discord's green.
const swatches = nodes(tree()).filter(x => x.click && !x.c?.length);
check("swatches", swatches.length, 40);
C.uiClick(swatches[21].click, 0); await settle();
check("a click on one fills the field", [inputs().map(i => i.v), await copy()], [["00FF00", "#2ecc71"], secret("[#00ff00,#2ecc71]")]);

// Another account signs in: neither the colours of the first one's bio nor its half-made choice.
const signIn = (id, name) => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: name }, guilds: [] } }));
signIn("2", "other"); await settle();
check("another account while the settings are open: starts over, with its name", [inputs().map(i => i.v), text(tree()).includes("other")], [["#000000", "#000000"], true]);
C.settingsExpanded("FakeProfileThemes", false); await settle();
C.settingsExpanded("FakeProfileThemes", true); await settle();
check("another account: not the first one's colours", inputs().map(i => i.v), ["#000000", "#000000"]);
seen(profile("2", secret("[#0000ff,#ff00ff]")));
C.settingsExpanded("FakeProfileThemes", false); await settle();
C.settingsExpanded("FakeProfileThemes", true); await settle();
check("another account: its own, once its profile was seen", inputs().map(i => i.v), ["#0000ff", "#ff00ff"]);
done();
