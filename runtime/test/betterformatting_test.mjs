// Node test: BetterFormatting's toolbar stand-in (the chat bar's "Format" menu) through the real
// cinder.js and stores. A format wraps the whole message (spaces kept outside), the same format
// takes it off again, and the box is only written while it still holds what the menu read.
// Run: node runtime/test/betterformatting_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let draft = "", canWrite = true, now = 1000, menus = "yes", box = "yes";
const slots = new Map();
const replaced = [], copied = [], toasts = [], opened = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, uiSet: (name, json) => { slots.set(name, json); },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", states: { "menu.element": menus, "composer.text": box } }),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    draftText: () => draft,
    replaceDraftText: (expected, text, id) => { check("current destination", id, "200"); if (!canWrite) return canWrite; replaced.push([expected, text]); if (draft === expected) draft = text; return true; },
    copy: t => { copied.push(t); return true; },
    toast: t => { toasts.push(t); return true; },
    contextMenuOpen: id => { opened.push(id); return true; },
});
// Run this fixture with the desktop fallback. UpsideDownText exercises the same helper with Intl.
const segmenter = globalThis.Intl?.Segmenter;
if (segmenter) Intl.Segmenter = undefined;
const M = await bundle("plugins/betterFormatting/index.tsx");
if (segmenter) Intl.Segmenter = segmenter;
C.sync();
C.flux("READY", JSON.stringify({ d: {
    user: { id: "1", username: "test" },
    private_channels: [{ id: "200", type: 1, recipient_ids: ["8"] }],
} }));
C.paneChannel("200");

const { toggleWrap, activeFormats, applyFormat, FormatMenu, format } = M;
check("wrap", toggleWrap("hello", "^^"), "^^hello^^");
check("unwrap", toggleWrap("^^hello^^", "^^"), "hello");
check("spaces and line breaks stay outside", toggleWrap("  hi there \n", "%%"), "  %%hi there%% \n");
check("unwrap keeps them too", toggleWrap(" %%hi%% ", "%%"), " hi ");
check("empty stays empty", toggleWrap("   ", "^^"), "   ");
check("a bare wrapper is wrapped, not unwrapped", toggleWrap("^^", "^^"), "^^^^^^");
check("another format's wrapper is wrapped around", toggleWrap("##a##", "^^"), "^^##a##^^");
check("wrapped text formats on send as before", format(toggleWrap("hi", "^^")), "ʰᶦ");

check("emoji between two letters", format("&&A😀B&&"), "ᗺ😀∀");
check("joined emoji, flags and accents", format("x &&a\u0301👩🏽‍💻🇸🇪&& y"), "x 🇸🇪👩🏽‍💻a\u0301 y");
check("keycap and line break", format("&&a\r\n1️⃣b&&"), "q1️⃣\r\nɐ");
check("upside down without reordering", format("&&a😀b&&", { ...M.default.settings.store, reorderUpsidedown: false }), "ɐ😀q");

// Two settings can share a wrapper after the user edits one of them.
const reused = { ...M.default.settings.store, superscriptFormat: false, smallcapsWrapper: "^^" };
check("a disabled superscript wrapper can be reused for smallcaps", format("^^hi^^", reused), "ʜɪ");
check("a disabled reverse wrapper cannot reverse or flip smallcaps",
    format("&&abc&&", { ...reused, smallcapsWrapper: "&&", upsidedownFormat: false }), "ᴀʙᴄ");
check("an inactive fullwidth wrapper can be reused for superscript",
    format("##hi##", { ...reused, fullwidthFormat: false, superscriptFormat: true, superscriptWrapper: "##" }), "ʰᶦ");
check("no active format leaves reused wrappers as typed", format("^^hi^^", { ...reused, smallcapsFormat: false }), "^^hi^^");
check("reusing a wrapper does not change escaped text", format("\\^^hi^^", reused), "\\^^hi^^");

// The menu wraps the whole draft, including markup and links.
for (const token of [
    "<@123>", "<@!123>", "<@&123>", "<#123>", "<:wave:456>", "<a:wave:456>", "</go home:123>",
    "<t:123:F>", "<t:-1:s>", "<t:-20:S>", "@everyone", "@here", ":wave:",
    "`code`", "``a ` b``", "```js\n##hi##\n```", "<https://example.invalid/x>",
    "https://example.invalid/a", "HTTPS://example.invalid/b", "[A](https://example.invalid/a_(b))",
]) {
    check("fullwidth keeps " + token, format("##a " + token + " b##"), "ａ　" + token + "　ｂ");
    check("reverse keeps " + token, format("&&a " + token + " b&&"), "q " + token + " ɐ");
}
check("a trailing URL keeps the fullwidth closer outside", format("##hi https://example.invalid/a##"), "ｈｉ　https://example.invalid/a");
check("a time is not an emoji", format("##at 12:30:45##"), "ａｔ　１２：３０：４５");
check("an emoji made of digits is kept", format("##a :100: b##"), "ａ　:100:　ｂ");
check("a wrapper in a link is plain text", format("https://example.invalid/a##hi##"), "https://example.invalid/a##hi##");
check("links and mentions reverse as units", format("&&<@123> https://example.invalid/a&&"), "https://example.invalid/a <@123>");
check("private-use characters are ordinary input", format("&&\ue000<@123>\ue001&&"), "\ue001<@123>\ue000");
check("a custom private-use wrapper still works",
    format("\ue000a <@123>\ue000", { ...reused, smallcapsWrapper: "\ue000" }), "ᴀ <@123>");

check("default active formats", activeFormats().map(f => f.wrapper), ["^^", "%%", "##", "&&", "=="]);
check("custom wrapper and an extra format", activeFormats({ ...Object.fromEntries(activeFormats().map(f => [f.id + "Format", true])),
    superscriptWrapper: "^^", smallcapsWrapper: "%%", fullwidthWrapper: "##", upsidedownWrapper: "&&", variedWrapper: "~~",
    leetFormat: true, leetWrapper: "++" }).map(f => f.wrapper), ["^^", "%%", "##", "&&", "~~", "++"]);

const items = () => JSON.parse(C.navMenu(opened.at(-1)));
draft = "";
C.openContextMenu(undefined, () => FormatMenu());
let it = items();
check("menu: one item per active format", it.map(i => i.label), ["Superscript   ^^text^^", "Smallcaps   %%text%%", "Fullwidth   ##text##", "Upside Down   &&text&&", "Varied Caps   ==text=="]);
check("menu: all off while the message box is empty", it.every(i => i.disabled), true);

draft = "good morning";
C.openContextMenu(undefined, () => FormatMenu());
it = items();
check("menu: on once there is text", it.every(i => !i.disabled), true);
C.menuAction("Cinder", `${opened.at(-1)}|${it.find(i => i.label.startsWith("Smallcaps")).id}`);
check("Smallcaps wraps the message, replacing what was read", [replaced.at(-1), draft], [["good morning", "%%good morning%%"], "%%good morning%%"]);
C.openContextMenu(undefined, () => FormatMenu());
C.menuAction("Cinder", `${opened.at(-1)}|${items().find(i => i.label.startsWith("Smallcaps")).id}`);
check("Smallcaps again takes it off", draft, "good morning");

canWrite = null;
applyFormat("^^");
check("changed destination: neither edit nor copy", [copied.length, toasts.length, draft], [0, 0, "good morning"]);
canWrite = false;
applyFormat("^^");
check("box can't be written: copied, with a toast", [copied, toasts.length, draft], [["^^good morning^^"], 1, "good morning"]);

canWrite = true;
C.openContextMenu(undefined, () => FormatMenu());
const pending = `${opened.at(-1)}|${items()[0].id}`;
C.flux("READY", JSON.stringify({ d: {
    user: { id: "2", username: "other" },
    private_channels: [{ id: "200", type: 1, recipient_ids: ["8"] }],
} }));
C.paneChannel("200");
C.menuAction("Cinder", pending);
check("old format menu cannot edit the same chat after login", [draft, copied.length], ["good morning", 1]);
C.openContextMenu(undefined, () => FormatMenu());
C.menuAction("Cinder", `${opened.at(-1)}|${items()[0].id}`);
check("a new format menu works", draft, "^^good morning^^");

stored.set("BetterFormatting.superscriptFormat", false);
stored.set("BetterFormatting.smallcapsFormat", false);
stored.set("BetterFormatting.fullwidthFormat", false);
stored.set("BetterFormatting.upsidedownFormat", false);
stored.set("BetterFormatting.variedFormat", false);
C.settingsChanged?.();
C.openContextMenu(undefined, () => FormatMenu());
check("no active formats: one disabled note", items().map(i => [i.label, i.disabled]), [["No formats are active", true]]);

// ---- mentions, and formats that are off inside others
const on = { ...M.default.settings.store, superscriptFormat: true, smallcapsFormat: true, fullwidthFormat: true, upsidedownFormat: true, variedFormat: true };
const wide = s => [...s].map(c => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("");
check("full width after a mention", format("@everyone ##hi##", on), `@everyone ${wide("hi")}`);
check("with digits in it", format("@bob ##1234##", on), `@bob ${wide("1234")}`);
check("a name with its number stays as typed", format("@a^^b^^c#1234 ##hi##", on), `@a^^b^^c#1234 ${wide("hi")}`);
check("a format that is off isn't applied inside another", format("##++ae++##", on), wide("++ae++"));
check("one that is on is", format("##++ae++##", { ...on, leetFormat: true }), wide("43"));

// ---- the button is only there for its menu
const shown = () => {
    C.uiSchedule(true);
    for (let i = 0; i < 4; i++) { now += 300; C.tick(); }
    return (slots.get("chatbar-buttons") ?? "").includes("Format message");
};
check("the button, where its menu can open", shown(), true);
box = "no"; C.hostChanged();
draft = "";
M.default.settings.store.smallcapsFormat = true;
C.openContextMenu(undefined, () => FormatMenu());
const small = items().find(i => i.label.startsWith("Smallcaps"));
check("box can't be read (Linux for now): the formats are on all the same", small.disabled ?? false, false);
C.menuAction("Cinder", `${opened.at(-1)}|${small.id}`);
check("and one is copied, with a toast", [copied.at(-1), toasts.length], ["%%text%%", 2]);
check("the button is there", shown(), true);
menus = "no"; C.hostChanged();
check("none where it can't", shown(), false);
check("the wrappers work there too", format("##hi##", on), wide("hi"));

done();
