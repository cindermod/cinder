// Node test: ExpressionManager's "Clone Sticker" as Vencord's: the message menu item opens the clone
// dialog (a custom name and the servers you can add the sticker to), and a click on a server clones
// it there. Server candidates and sticker slots against Vencord's getGuildCandidates /
// getGuildMaxStickerSlots, slot counts kept current by GUILD_STICKERS_UPDATE. Run:
// node runtime/test/expressionmanager_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

// Vencord's own (src/plugins/expressionManager/stickers.tsx), on a Discord Guild record.
const VencordLimits = { 0: 5, 1: 15, 2: 30, 3: 60 };
function vencordMaxStickerSlots(guild) {
    if (guild.features.has("MORE_STICKERS") && guild.premiumTier === 3) return 120;
    return VencordLimits[guild.premiumTier] ?? VencordLimits[0];
}

const rests = [], toasts = [], uiSlots = new Map();
let answer = () => [200, "{}", ""];
let now = 1000, windows = true, bar = true, toastsWork = true, enabled = true;
let hold = null;   // an array: downloads wait in it
const notices = [], notifications = [];
const stored = new Map();
delete globalThis.Blob; delete globalThis.File; delete globalThis.FormData;
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled, toast: msg => { if (toastsWork) toasts.push(msg); return toastsWork; },
    noticeShow: (id, message, button) => { if (bar) notices.push({ id, message, button }); return bar; }, noticeClear: () => true,
    notify: (title, body, id) => { notifications.push({ id, title, body }); return true; },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => windows, modalClose: key => C.modalClosed(key),
    rest: (id, method, url, body, contentType) => {
        rests.push({ method, url, body, contentType });
        const [st, b, err] = answer(method, url);
        queueMicrotask(() => globalThis.__cinderRestDone(id, String(st), b, err));
        return true;
    },
    fetch: (id, method, url) => {
        const go = () => globalThis.__cinderFetchDone(id, "200", "", "HTTP/1.1 200\r\ncontent-type: image/png", new Uint8Array([1, 2, 3]).buffer);
        if (hold) hold.push(go);
        else queueMicrotask(go);
        return true;
    },
}, { allowErrors: /Failed to clone a sticker Error, status 400, code 30039|Failed to edit Emoji Error, status 403, code 50013/ });   // the API errors the test answers with
const [{ getGuildCandidates, getGuildMaxStickerSlots }, { renderAll }] = await bundle(["plugins/expressionManager/index.tsx", "cinder/ui"]);
C.sync();

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

// ---- 1. sticker slots: Vencord's table ------------------------------------------------------------
const slotCases = [];
for (const tier of [0, 1, 2, 3, undefined]) for (const features of [[], ["MORE_STICKERS"]]) slotCases.push({ tier, features });
check("sticker slots: Vencord's getGuildMaxStickerSlots",
    slotCases.map(({ tier, features }) => getGuildMaxStickerSlots({ premium_tier: tier, features })),
    slotCases.map(({ tier, features }) => vencordMaxStickerSlots({ premiumTier: tier ?? 0, features: new Set(features) })));

// ---- 2. which servers the dialog offers -----------------------------------------------------------
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
const stickers = k => Array.from({ length: k }, (_, i) => ({ id: `s${k}-${i}`, name: `s${i}` }));
const guild = (id, name, o = {}) => ({ id, name, owner_id: "9", roles: [{ id, permissions: "0" }], premium_tier: 0, features: [], stickers: [], ...o });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [
        guild("full", "Full (owner, 5/5)", { owner_id: "1", stickers: stickers(5) }),
        guild("perm", "Perm (create expressions)", { roles: [{ id: "perm", permissions: "0" }, { id: "r", permissions: P([43]) }], stickers: stickers(2) }),
        guild("none", "None (no permission)"),
        guild("manage", "Manage (manage only)", { roles: [{ id: "manage", permissions: "0" }, { id: "r", permissions: P([30]) }] }),
        guild("admin", "Admin (administrator)", { roles: [{ id: "admin", permissions: "0" }, { id: "r", permissions: P([3]) }] }),
        guild("big", "Big (tier 3, more stickers)", { owner_id: "1", premium_tier: 3, features: ["MORE_STICKERS"], stickers: stickers(61) }),
        guild("t3", "T3 (tier 3, 60/60)", { owner_id: "1", premium_tier: 3, stickers: stickers(60) }),
        guild("unknown", "Unknown (stickers not sent)", { owner_id: "1", stickers: undefined }),
    ],
    merged_members: [[], [{ user_id: "1", roles: ["r"] }], [{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["r"] }], [{ user_id: "1", roles: ["r"] }], [], [], []],
} }));
const names = () => getGuildCandidates().map(g => g.id);
check("candidates: owner or create expressions, a free slot, by name", names(), ["admin", "big", "perm", "unknown"]);
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "full", stickers: stickers(4) } }));
check("GUILD_STICKERS_UPDATE frees a slot", names(), ["admin", "big", "full", "perm", "unknown"]);
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "perm", stickers: stickers(5) } }));
check("GUILD_STICKERS_UPDATE fills one", names(), ["admin", "big", "full", "unknown"]);

// ---- 3. the message menu --------------------------------------------------------------------------
const menu = msg => JSON.parse(C.messageMenu("ExpressionManager", JSON.stringify({ id: "5", channel_id: "c", content: "", author: { id: "8" }, ...msg })) ?? "null")?.add ?? [];
const png = { id: "42", name: "wave", format_type: 1 }, lottie = { id: "44", name: "anim", format_type: 3 }, gif = { id: "45", name: "dance", format_type: 4 };
check("menu: one sticker, Lottie left out", menu({ sticker_items: [png, lottie] }).filter(i => i.label.startsWith("Clone Sticker")).map(i => i.label), ["Clone Sticker"]);
check("menu: several stickers are named", menu({ sticker_items: [png, gif] }).filter(i => i.label.startsWith("Clone Sticker")).map(i => i.label), ["Clone Sticker (wave)", "Clone Sticker (dance)"]);

// The limit is on choices. Emojis already in the selected server cannot be cloned there.
C.setSelected("c", "full");
const local = Array.from({ length: 5 }, (_, i) => ({ id: String(300 + i), name: "local" + i }));
C.flux("GUILD_EMOJIS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_EMOJIS_UPDATE", d: { guild_id: "full", emojis: local } }));
const prefix = local.map(e => `<:${e.name}:${e.id}>`).join(" ");
const other = "<:one:401> <a:two:402> <:one:401> <:three:403> <:four:404> <:five:405> <:six:406>";
const labels = msg => menu(msg).map(i => i.label).filter(s => s.startsWith("Clone :"));
const firstFive = ["one", "two", "three", "four", "five"].map(n => `Clone :${n}: to Full (owner, 5/5)`);
check("skip local emojis before counting clone choices", labels({ content: prefix + " " + other }), firstFive);
check("a forwarded message keeps five eligible emojis", labels({ message_snapshots: [{ message: { content: prefix + " " + other } }] }), firstFive);
check("duplicates do not use a slot and there is no sixth choice", labels({ content: other }), firstFive);
check("no clone choices for local emojis alone", labels({ content: prefix }), []);
C.setSelected(undefined, undefined);

// ---- 4. the dialog -------------------------------------------------------------------------------
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const tick = () => { now += 300; C.tick?.(); renderAll(); };
const modal = () => [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([k]) => k).pop();
const tree = () => JSON.parse(uiSlots.get(modal()) || "null");
const rowOf = name => nodes(tree()).find(x => x.click && text(x).trim().endsWith(name));   // (after the icon or acronym)
const typeName = v => { C.uiInput(nodes(tree()).find(x => x.t === "input").id, v); tick(); };
const posted = () => rests.filter(r => r.method === "POST").map(r => [r.url, /name="name"\r\n\r\n([^\r]*)/.exec(Buffer.from(r.body).toString("latin1"))?.[1]]);

answer = (method, url) => url === "/stickers/42"
    ? [200, JSON.stringify({ ...png, tags: "wave", description: "hi" }), ""]
    : [201, `{"id":"99","name":"x"}`, ""];
const open = async item => { C.menuAction("ExpressionManager", item.id); await settle(); tick(); };
await open(menu({ sticker_items: [png] }).find(i => i.label === "Clone Sticker"));
check("dialog: the sticker is fetched (not in any server)", rests.map(r => `${r.method} ${r.url}`), ["GET /stickers/42"]);
check("dialog: title and servers", [text(tree()).includes("Clone wave"), ["Admin (administrator)", "Big (tier 3, more stickers)", "Full (owner, 5/5)", "Unknown (stickers not sent)"].map(n => !!rowOf(n))], [true, [true, true, true, true]]);
check("dialog: name filled in", nodes(tree()).find(x => x.t === "input")?.v, "wave");
// A slot fills before a click arrives. Neither the old row nor the row that moves into it can receive the clone.
const adminRow = rowOf("Admin (administrator)").click, bigRow = rowOf("Big (tier 3, more stickers)").click;
tick();
check("a redraw keeps the clone target", rowOf("Big (tier 3, more stickers)").click, bigRow);
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "admin", stickers: stickers(5) } }));
C.uiClick(adminRow, 0);
await settle(); tick();
check("a server that just filled up is skipped before redraw", posted(), []);
check("the clone list shrank", !!rowOf("Admin (administrator)"), false);
const priorClones = posted().length;
C.uiClick(bigRow, 0);
await settle(); tick();
check("a late clone click cannot change servers", posted().length, priorClones);
typeName("x");
check("dialog: a name under 2 characters is refused", text(tree()).includes("Name must be between 2 and 30 characters"), true);
C.uiClick(rowOf("Big (tier 3, more stickers)").click, 0); await settle(); tick();
check("clone: last valid name, to the clicked server", posted(), [["/guilds/big/stickers", "wave"]]);
check("clone: Vencord's toast", toasts.at(-1), "Successfully cloned wave to Big (tier 3, more stickers)!");
typeName("wavy");
check("dialog: a valid name clears the error", text(tree()).includes("Name must be between"), false);
answer = () => [400, JSON.stringify({ code: 30039, message: "Maximum number of stickers reached (5)" }), "HTTP 400"];   // as core/rest.cpp reports an API error
C.uiClick(rowOf("Full (owner, 5/5)").click, 0); await settle(); tick();
check("clone: new name used", posted().at(-1), ["/guilds/full/stickers", "wavy"]);
check("clone failed: Discord's message, as Vencord shows it", toasts.at(-1), "Failed to clone: Maximum number of stickers reached (5)");

// A sticker one of your servers has is taken from it (Vencord: StickersStore), no request.
rests.length = 0;
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "none", stickers: [{ id: "45", name: "dance", tags: "dance", format_type: 4 }] } }));
await open(menu({ sticker_items: [png, gif] }).find(i => i.label === "Clone Sticker (dance)"));
check("dialog: a known sticker is not fetched", [rests.length, text(tree()).includes("Clone dance")], [0, true]);

// ---- 5. edit and delete ----------------------------------------------------------------------------
const emoji = (id, name, o = {}) => ({ id, name, animated: false, ...o });
C.flux("GUILD_EMOJIS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_EMOJIS_UPDATE", d: { guild_id: "manage", emojis: [emoji("70", "party")] } }));
C.flux("GUILD_EMOJIS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_EMOJIS_UPDATE", d: { guild_id: "none", emojis: [emoji("71", "locked")] } }));
C.flux("GUILD_EMOJIS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_EMOJIS_UPDATE", d: { guild_id: "perm", emojis: [emoji("72", "mine", { user: { id: "1" } }), emoji("73", "theirs", { user: { id: "8" } })] } }));
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "manage", stickers: [{ id: "80", name: "hop", description: "a hop", tags: "rabbit", format_type: 1 }] } }));

const close = () => { for (const [k, v] of uiSlots) if (k.startsWith("modal:") && v) C.modalClosed(k.slice(6)); tick(); };
const button = t => nodes(tree()).find(x => x.click && text(x).trim() === t);
const press = async t => { C.uiClick(button(t).click, 0); await settle(); tick(); };
const type = (i, v) => { C.uiInput(nodes(tree()).filter(x => x.t === "input")[i].id, v); tick(); };
const writes = () => rests.filter(r => r.method !== "GET").map(r => [r.method, r.url, r.body ? JSON.parse(r.body) : null]);
const picker = async (id, name, label) => {
    const item = JSON.parse(C.navMenu("expression-picker", id, name)).find(i => i.label === label);
    if (!item) return false;
    C.menuAction("ExpressionManager", `expression-picker|${item.id}`); await settle(); tick();
    return true;
};
const pickerLabels = (id, name) => JSON.parse(C.navMenu("expression-picker", id, name)).map(i => i.label).filter(l => /^(Edit|Delete)/.test(l));
close();
check("picker: edit and delete where you may manage", pickerLabels("70", "party"), ["Edit Emoji", "Delete Emoji"]);
check("picker: neither where you may not", pickerLabels("71", "locked"), []);
check("picker: with create expressions only your own", [pickerLabels("72", "mine"), pickerLabels("73", "theirs")], [["Edit Emoji", "Delete Emoji"], []]);

rests.length = 0; answer = () => [200, "{}", ""];
await picker("70", "party", "Edit Emoji");
check("edit: the emoji and its server", [text(tree()).includes("Edit party"), text(tree()).includes("Manage (manage only)"), nodes(tree()).filter(x => x.t === "input").map(x => x.v)], [true, true, ["party"]]);
await press("Save");
check("edit: nothing changed, nothing sent, closed", [writes(), modal()], [[], undefined]);
await picker("70", "party", "Edit Emoji");
type(0, "party time");
check("edit: a name Discord refuses is explained", text(tree()).includes("2 to 32 letters, digits and underscores"), true);
if (button("Save")) await press("Save");
check("edit: and not sent", writes(), []);
type(0, "party_time");
answer = () => [403, JSON.stringify({ code: 50013, message: "Missing Permissions" }), "HTTP 403"];
await press("Save");
check("edit: Discord's answer is shown, the dialog stays", [text(tree()).includes("Missing Permissions"), nodes(tree()).find(x => x.t === "input").v], [true, "party_time"]);
rests.length = 0; answer = () => [200, "{}", ""];
await press("Save");
check("edit: renames the emoji", [writes(), modal(), toasts.at(-1)], [[["PATCH", "/guilds/manage/emojis/70", { name: "party_time" }]], undefined, "Emoji saved."]);

rests.length = 0;
const stickerItems = () => menu({ sticker_items: [{ id: "80", name: "hop", format_type: 1 }, png] }).filter(i => /^(Edit|Delete)/.test(i.label));
check("menu: only your servers' stickers", stickerItems().map(i => i.label), ["Edit Sticker (hop)", "Delete Sticker (hop)"]);
await open(stickerItems()[0]);
check("sticker: all three fields", nodes(tree()).filter(x => x.t === "input").map(x => x.v), ["hop", "a hop", "rabbit"]);
type(1, "");
await press("Save");
check("sticker: only what changed is sent, an empty description too", writes(), [["PATCH", "/guilds/manage/stickers/80", { description: "" }]]);

rests.length = 0;
await open(stickerItems()[1]);
check("delete: asks first", [writes(), text(tree()).includes("Are you sure you want to delete this sticker")], [[], true]);
await press("Cancel");
check("delete: cancel deletes nothing", [writes(), modal()], [[], undefined]);
await open(stickerItems()[1]);
await press("Delete");
check("delete: after the answer", [writes(), modal(), toasts.at(-1)], [[["DELETE", "/guilds/manage/stickers/80", null]], undefined, "Sticker deleted successfully."]);

// A field left alone is not sent, whatever is in it.
rests.length = 0;
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "manage", stickers: [{ id: "80", name: "hop", description: "  a hop ", tags: " rabbit ", format_type: 1 }] } }));
await open(stickerItems()[0]);
type(0, " jump ");
await press("Save");
check("sticker: only the name changed: only the name is sent", writes(), [["PATCH", "/guilds/manage/stickers/80", { name: "jump" }]]);
rests.length = 0;
await open(stickerItems()[0]);
type(1, "  a hop  "); type(1, "  a hop ");
await press("Save");
check("sticker: typed and put back: nothing is sent", writes(), []);

// Clicks that come before the window is drawn again: one question, one answer.
const twice = async (a, b) => { const [x, y] = [button(a).click, button(b).click]; C.uiClick(x, 0); C.uiClick(y, 0); await settle(); tick(); };
rests.length = 0;
await picker("70", "party", "Delete Emoji"); await twice("Delete", "Delete");
check("delete clicked twice: once", writes(), [["DELETE", "/guilds/manage/emojis/70", null]]);
rests.length = 0;
await picker("70", "party", "Delete Emoji"); await twice("Cancel", "Delete");
check("Cancel and at once Delete: nothing is deleted", [writes(), modal()], [[], undefined]);
await picker("70", "party", "Edit Emoji"); type(0, "other"); await twice("Cancel", "Save"); close();
check("Cancel and at once Save: nothing is saved", writes(), []);
await picker("70", "party", "Edit Emoji"); type(0, "other"); await twice("Save", "Save"); close();
check("Save clicked twice: once", writes(), [["PATCH", "/guilds/manage/emojis/70", { name: "other" }]]);
rests.length = 0; answer = () => [403, JSON.stringify({ code: 50013, message: "Missing Permissions" }), "HTTP 403"];
await picker("70", "party", "Edit Emoji"); type(0, "other"); await press("Save"); answer = () => [200, "{}", ""]; await press("Save");
check("refused, then saved again: both are sent", [writes().length, modal()], [2, undefined]);

// What changed while the question or the dialog was open counts.
const rights = b => C.flux("GUILD_ROLE_UPDATE", JSON.stringify({ op: 0, t: "GUILD_ROLE_UPDATE", d: { guild_id: "manage", role: { id: "r", permissions: P(b) } } }));
const switchedOff = [
    ["the setting off", () => stored.set("ExpressionManager.editAndDelete", false), () => stored.set("ExpressionManager.editAndDelete", true)],
    ["the right gone", () => rights([]), () => rights([30])],
    ["the plugin off", () => { enabled = false; C.sync(); }, () => { enabled = true; C.sync(); }],
];
for (const [what, off, on] of switchedOff) {
    rests.length = 0;
    await picker("70", "party", "Delete Emoji"); off(); await press("Delete"); on(); close();
    await picker("70", "party", "Edit Emoji"); type(0, "other"); off(); await press("Save"); on(); close();
    check(`${what} while it was open: nothing is written`, writes(), []);
}

// Without windows (macOS for now) the notice bar asks, and only its button deletes.
const pick = () => picker("70", "party", "Delete Emoji");
const answerNotice = async (n, what = "button") => { C.noticeEvent(String(n.id), what); await settle(); };
rests.length = 0; notices.length = 0; windows = false;
await pick(); await pick();
check("no window: asks in the notice bar, once", [writes(), notices.map(n => [n.message, n.button])], [[], [["Delete party from Manage (manage only)?", "Delete"]]]);
await answerNotice(notices[0], "close");
await pick();
check("no window: dismissed is a no, choosing it again asks again", [writes(), notices.length], [[], 2]);
await answerNotice(notices[1]);
check("no window: its button deletes", writes(), [["DELETE", "/guilds/manage/emojis/70", null]]);

// The review's order: no window, then one that is cancelled, then none again.
rests.length = 0; notices.length = 0;
await pick();
windows = true; await pick(); await press("Cancel"); windows = false;
await pick();
check("a cancel in between: nothing is deleted", writes(), []);
await answerNotice(notices[0]);
check("a cancel in between: the first question's button no longer counts", writes(), []);
await answerNotice(notices.at(-1));
check("a cancel in between: the new question's does", [notices.length, writes()], [2, [["DELETE", "/guilds/manage/emojis/70", null]]]);

rests.length = 0; notices.length = 0; toastsWork = false;
await pick(); await pick();
check("toasts don't work: the question is in the bar all the same, nothing deleted", [notices.length, writes()], [1, []]);
enabled = false; C.sync(); await answerNotice(notices[0]); enabled = true; C.sync();
check("the plugin switched off and on: the old question no longer counts", writes(), []);
toastsWork = true; bar = false; notices.length = 0;
for (let i = 0; i < 3; i++) await pick();
for (const n of notifications) C.notificationClick(n.id);
await settle();
check("no window and no notice bar: nothing is deleted, however often it is chosen", writes(), []);
bar = true;

await picker("70", "party", "Edit Emoji");
check("no window: edit says so", toasts.at(-1), "Cinder can't open a window here yet");

stored.set("ExpressionManager.editAndDelete", false);
check("setting off: neither item", [pickerLabels("70", "party"), stickerItems()], [[], []]);

// ---- a download, dialog or question that outlasts the login or the plugin
const logIn = id => {
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: `u${id}` }, guilds: [guild("own", "Own", { owner_id: id })], merged_members: [[]] } }));
    C.flux("GUILD_EMOJIS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_EMOJIS_UPDATE", d: { guild_id: "own", emojis: [emoji("90", "keep")] } }));
};
stored.set("ExpressionManager.editAndDelete", true);
windows = bar = toastsWork = enabled = true;
const cloned = async meanwhile => {
    logIn("1");
    rests.length = toasts.length = 0;
    answer = () => [201, `{"id":"99","name":"x"}`, ""];
    await open(menu({ sticker_items: [gif] }).find(i => i.label.startsWith("Clone Sticker")));
    hold = [];
    C.uiClick(rowOf("Own").click, 0); await settle();
    meanwhile();
    const held = hold; hold = null;
    for (const go of held) go();
    await settle(); tick(); close();
    return [held.length, rests.filter(r => r.method === "POST").length, toasts.length];
};
check("clone: the file arrives, nothing changed: sent", (await cloned(() => { }))[1], 1);
check("clone: another account signed in meanwhile: not sent, nothing said", await cloned(() => logIn("2")), [1, 0, 0]);
check("clone: the plugin was turned off and on meanwhile: neither", await cloned(() => { for (enabled of [false, true]) C.syncOne("ExpressionManager"); }), [1, 0, 0]);
for (const [what, label, go] of [["delete", "Delete Emoji", "Delete"], ["edit", "Edit Emoji", "Save"]]) {
    logIn("1"); rests.length = 0;
    await picker("90", "keep", label);
    if (what === "edit") type(0, "renamed");
    check(`${what}: its window is open`, !!button(go), true);
    const click = button(go).click;
    logIn("2");
    C.uiClick(click, 0); await settle(); tick();
    check(`${what}: a window opened before the switch changes nothing after it`, writes(), []);
    close();
}

done();
