// Plugins' buttons in the bar over a message (@api/MessagePopover): only for the message the native side names, and
// gone with the message, the login, the permission or the plugin. No Discord and no requests.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000, held = false, works = true;
const off = new Set(), slots = new Map(), prefs = new Map(), wanted = [], drafts = [], copied = [];
const C = bootCinder({
    now: () => now, changesHeld: () => held, pluginEnabled: name => !off.has(name),
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : prefs.get(p + "." + k),
    settingSet: (p, k, v) => prefs.set(p + "." + k, v),
    uiSet: (name, json) => { slots.set(name, json); }, modalOpen: () => true,
    appendDraftText: t => drafts.push(t) > 0, copy: t => { copied.push(t); return true; }, toast: () => true,
    messagePopoverWant: on => { if (on !== undefined) wanted.push(on); return works; },
});
const NAMES = ["QuickMention", "ViewRaw", "HideMedia", "AddAttachments", "Translate"];
const [api] = await bundle(["@api/MessagePopover", ...NAMES.map(n => `plugins/${n[0].toLowerCase()}${n.slice(1)}/index.tsx`)], { imports: BOOT_IMPORTS });
C.sync();
check("the bar is wanted once", wanted, [true]);

const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const settle = async () => { for (let i = 0; i < 4; i++) { now += 300; C.tick(); await Promise.resolve(); } };
const ready = id => flux("READY", {
    user: { id, username: "me" }, session_id: "s" + id, private_channels: [{ id: "70", type: 1, recipient_ids: ["2"] }],
    guilds: [{ id: "10", owner_id: "9", roles: [{ id: "10", permissions: String((1n << 10n) | (1n << 11n) | (1n << 15n)) }], channels: [{ id: "100", type: 0 }] }],
});
const say = (id, author, extra = {}) => flux("MESSAGE_CREATE", { id, channel_id: "100", guild_id: "10", type: 0, content: "hi", author: { id: author }, attachments: [], embeds: [], ...extra });
ready("1");
C.paneChannel("100");
say("50", "8");
say("51", "1", { content: "", attachments: [{ id: "7", filename: "a.png" }] });
await settle();

const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const bar = id => nodes(JSON.parse(slots.get("message-popover:" + id) || "null")).filter(n => n.al);
const labels = id => bar(id).map(n => n.al).sort();
const button = (id, label) => bar(id).find(n => n.al === label);
check("nothing is built before a message has the bar", [...slots.keys()].filter(k => k.startsWith("message-popover:")), []);

const RAW = "View Raw (Left Click) / Copy Raw (Right Click)";
C.messagePopoverShown("50");
await settle();
check("someone else's text", labels("50"), ["Quick Mention", "Translate", RAW]);
C.messagePopoverShown("51");
await settle();
check("my picture without text, and the first message's are gone", [labels("51"), slots.get("message-popover:50")], [["Add Attachments", "Hide Media", "Quick Mention", RAW], ""]);

C.uiClick(button("51", "Quick Mention").click, 0);
check("a click", drafts, ["<@1> "]);
const old = button("51", "Quick Mention").click;
C.messagePopoverShown("50");
C.uiClick(old, 0);
check("the button of the message before does nothing", drafts.length, 1);
await settle();
C.uiClick(button("50", RAW).click, 2);
check("a right-click has its own action", copied, ["hi"]);
C.uiClick(button("50", RAW).click, 0);
await settle();
ok("a left-click opens the window", [...slots].some(([k, v]) => k.startsWith("modal:") && v.includes("Raw Message Data")));

prefs.set("Cinder.uiElements", JSON.stringify({ messagePopoverButtons: { Translate: { enabled: false } } }));
flux("MESSAGE_UPDATE", { id: "50", channel_id: "100", content: "other" });
await settle();
check("one turned off in the settings", labels("50"), ["Quick Mention", RAW]);
flux("CHANNEL_UPDATE", { id: "100", guild_id: "10", type: 0, permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(1n << 11n) }] });
await settle();
check("no posting, no mention", labels("50"), [RAW]);
flux("MESSAGE_DELETE", { id: "50", channel_id: "100" });
await settle();
check("a deleted message, which MessageLogger can still show, keeps them", labels("50"), [RAW]);
C.messagePopoverShown("404");
await settle();
check("an unknown message has none", [labels("404"), slots.get("message-popover:50")], [[], ""]);

C.messagePopoverShown("51");
await settle();
const before = button("51", RAW).click;
held = true;
C.uiClick(before, 2);
check("no action while the login is uncertain", copied.length, 1);
held = false;
ready("3");
await settle();
check("another login: gone until a message has the bar again", labels("51"), []);

C.paneChannel("100");
say("52", "8");
C.messagePopoverShown("52");
await settle();
off.add("ViewRaw");
C.sync();
await settle();
check("a plugin turned off takes its button along", labels("52"), ["Quick Mention"]);
const menu = name => JSON.parse(C.messageMenus(JSON.stringify({ id: "52", channel_id: "100", type: 0, content: "hi", author: { id: "8" }, attachments: [] }))).find(m => m.plugin === name)?.add?.map(i => i.label) ?? [];
C.paneChannel("70");
check("the menu has no second entry", menu("QuickMention"), []);
works = false;
flux("CHANNEL_UPDATE", { id: "100", guild_id: "10", type: 0, permission_overwrites: [] });
check("where there is no bar it has", [api.messagePopoverWorks(), menu("QuickMention")], [false, ["Quick Mention"]]);
for (const n of NAMES) off.add(n);
C.sync();
check("the last button turns the bar off", wanted, [true, false]);
done();
