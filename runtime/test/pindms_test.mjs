// Node test: PinDMs' order and category headers through the real cinder.js, stores and cinder/ui.
// Pins go to the native side (setPins) category by category, always as a custom order: by last
// message within a category, or as the user ordered them; a new message in a pinned DM re-sends
// the order when it moved. Each category with DMs gets a header in the slot "dm-top:<its first
// DM>" (ui/dm_row.cpp draws it above that row): its name, a chevron that turns when clicked, and
// Vencord's category menu on a right-click.
// Run: node runtime/test/pindms_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map(), sent = [], menus = [];
let enabled = true, held = false;
let delayClose = false;
const closing = [];
const finishClosing = () => { delayClose = false; for (const key of closing.splice(0)) C.modalClosed(key); };
const C = bootCinder({
    changesHeld: () => held,
    now: () => 1000, pluginEnabled: name => enabled && name === "PinDMs",
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    iconMarker: (src, svg) => (svg.includes("M5.3 9.3") ? "[v]" : "[>]"),
    nativeHelpers: p => (p === "PinDMs" ? JSON.stringify(["setPins"]) : "[]"),
    nativeCall: (p, name, args) => { sent.push(JSON.parse(args)[0]); return "null"; },
    modalOpen: () => true, modalClose: key => delayClose ? closing.push(key) : C.modalClosed(key),
    contextMenuOpen: navId => { menus.push(navId); return true; },
});
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));
const dm = (id, last) => ({ id, type: 1, recipient_ids: ["8" + id], last_message_id: last });
const [{ default: Plugin, syncPins }, data, { renderAll }, common] =
    await bundle(["plugins/pinDms/index.tsx", "plugins/pinDms/data.ts", "cinder/ui", "@webpack/common"]);
C.sync();
flux("READY", {
    session_id: "s", user: { id: "1", username: "me" }, guilds: [],
    private_channels: [dm("10", "100"), dm("11", "300"), dm("12", "200"), dm("13", "400")],
});
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); renderAll(); };
await settle();

const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const headers = () => Object.fromEntries([...uiSlots].filter(([k, v]) => k.startsWith("dm-top:") && v).sort().map(([k, v]) => [k, text(JSON.parse(v)).trim()]));
const last = () => sent[sent.length - 1];

data.createCategory({ id: "x", name: "Friends", color: 0xff0000, channels: ["10", "11"] });
data.createCategory({ id: "y", name: "Work", color: 0x00ff00, channels: ["12", "99"] });   // 99: not an open DM
data.createCategory({ id: "z", name: "Empty", color: 0x0000ff, channels: [] });
syncPins();
await settle();
check("by last message: grouped by category, newest first within each, closed DMs after them, as a custom order", last(), { ids: ["11", "10", "12", "99"], custom: true });
check("a header above each category's first DM; none for an empty category", headers(), { "dm-top:11": "Friends[v]", "dm-top:12": "Work[v]" });
const friends = nodes(JSON.parse(uiSlots.get("dm-top:11")))[0];
// The DM list declares row heights: the header's must be fixed for the native side to make room.
check("the header has a fixed height", JSON.parse(uiSlots.get("dm-top:11")).st?.h, 36);
const colours = nodes(friends).map(n => n.st?.color).filter(Boolean);
check("the header: clickable, the name in the category's colour", [!!friends.click, colours.length > 0], [true, true]);

const before = sent.length;
flux("MESSAGE_CREATE", { id: "500", channel_id: "10", type: 0, content: "hi", author: { id: "810", username: "u" } });
await settle();
check("a new message in a pinned DM moves it up in its category", [last(), headers()],
    [{ ids: ["10", "11", "12", "99"], custom: true }, { "dm-top:10": "Friends[v]", "dm-top:12": "Work[v]" }]);
const after = sent.length;
flux("MESSAGE_CREATE", { id: "501", channel_id: "13", type: 0, content: "hi", author: { id: "813", username: "u" } });
flux("MESSAGE_CREATE", { id: "502", channel_id: "10", type: 0, content: "hi", author: { id: "810", username: "u" } });
await settle();
check("no re-send for an unpinned DM, nor when the order stays", [after - before, sent.length - after], [1, 0]);

const beforeClick = sent.length;
C.uiClick(nodes(JSON.parse(uiSlots.get("dm-top:10")))[0].click, 0);   // the header moved to 10
await settle();
check("clicking a header collapses it: the chevron turns, its DMs stay (for now), nothing re-sent",
    [data.getCategory("x").collapsed, headers()["dm-top:10"], sent.length - beforeClick], [true, "Friends[>]", 0]);
flux("MESSAGE_CREATE", { id: "600", channel_id: "11", type: 0, flags: 64, content: "only you", author: { id: "811", username: "u" } });
await settle();
check("an ephemeral message does not move a pinned DM", [sent.length - beforeClick, headers()["dm-top:10"]], [0, "Friends[>]"]);
C.uiClick(nodes(JSON.parse(uiSlots.get("dm-top:10")))[0].click, 2);
const items = JSON.stringify(menus.length ? JSON.parse(C.navMenu(menus.at(-1), "", "")) : null);
check("right-click: Vencord's category menu", ["Edit Category", "Move Down", "Delete Category"].map(l => items.includes(l)), [true, true, true]);

const headerMenu = menus.at(-1);
const oldDelete = JSON.parse(items).find(i => i.label === "Delete Category");
const replacement = JSON.parse(C.navMenu(headerMenu, "", "")).find(i => i.label === "Delete Category");
C.menuAction("Cinder", `${headerMenu}|${oldDelete.id}`);
check("a refreshed header menu retires Delete", [oldDelete.id !== replacement.id, data.categoryLen()], [true, 3]);

C.uiClick(nodes(JSON.parse(uiSlots.get("dm-top:12")))[0].click, 2);
const secondHeader = menus.at(-1);
const otherActions = JSON.parse(C.navMenu(secondHeader, "", ""));
C.menuAction("Cinder", `${headerMenu}|${replacement.id}`);
check("another category also retires the first menu's Delete",
    [headerMenu !== secondHeader, otherActions.some(i => i.label === "Delete Category"), data.categoryLen()], [true, true, 3]);

Plugin.settings.store.pinOrder = 1;   // Custom
syncPins();
await settle();
check("custom order: the user's order within each category, closed DMs too", last(), { ids: ["10", "11", "12", "99"], custom: true });
data.moveCategory("y", -1);
syncPins();
await settle();
check("moving a category moves its DMs and header", [last().ids, headers()], [["12", "99", "10", "11"], { "dm-top:10": "Friends[>]", "dm-top:12": "Work[v]" }]);

// A pinned DM closed and opened again (review M1): it stays pinned (closed DMs are sent too) and the
// header follows the open DMs at once, in both orders.
data.addChannelToCategory("14", "x");
data.moveChannel("14", -1); data.moveChannel("14", -1);   // Friends: 14, 10, 11; 14 is closed
syncPins();
await settle();
check("custom: a closed pinned DM is sent; the header is on the first open one",
    [last().ids, headers()["dm-top:10"], headers()["dm-top:14"]], [["12", "99", "14", "10", "11"], "Friends[>]", undefined]);
const reopenBefore = sent.length;
flux("CHANNEL_CREATE", dm("14", "50"));
await settle();
check("custom: reopened, it is already pinned (nothing re-sent) and the header moves onto it",
    [sent.length - reopenBefore, headers()["dm-top:14"], headers()["dm-top:10"]], [0, "Friends[>]", undefined]);
flux("CHANNEL_DELETE", { id: "14", type: 1 });
await settle();
check("custom: closed again, the header goes back", [headers()["dm-top:10"], headers()["dm-top:14"]], ["Friends[>]", undefined]);
Plugin.settings.store.pinOrder = 0;   // by last message
syncPins();
await settle();
check("by last message: the closed DM after its category's open ones", last().ids, ["12", "99", "10", "11", "14"]);
flux("CHANNEL_CREATE", dm("14", "900"));   // reopened from a profile, newest in Friends, no message
await settle();
check("by last message: reopened, it moves to the top of its category with the header",
    [last().ids, headers()["dm-top:14"], headers()["dm-top:10"]], [["12", "99", "14", "10", "11"], "Friends[>]", undefined]);

// A DM's own menu, where no header is drawn (a PC): its menus have no submenus, so "Pin DMs" is one entry that opens a window
// with the categories and, for each, what Vencord has in its header's menu.
const labels = (nav, id) => JSON.parse(C.navMenu(nav, "8" + id, "")).filter(i => i.plugin === "PinDMs").map(i => i.label);
const press = async (nav, id, label) => {
    const item = JSON.parse(C.navMenu(nav, "8" + id, "")).find(i => i.label === label);
    C.menuAction("PinDMs", `${nav}|${item.id}`);
    await settle();
};
const windows = () => [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([, v]) => JSON.parse(v));
const shownText = () => windows().map(text).join("|");
const click = async (label, n = 0) => {
    const at = nodes(windows()[0]).filter(x => x.click && text(x).trim() === label)[n];
    if (!at) throw new Error(`no "${label}" to click in ${shownText()}`);
    C.uiClick(at.click, 0);
    await settle();
};
const names = () => data.currentUserCategories.map(c => c.name);
const saved = () => JSON.parse(JSON.stringify(Plugin.settings.store.userBasedCategoryList["1"])).map(c => [c.name, c.channels]);
check("before: Work, Friends and an empty category", saved(), [["Work", ["12", "99"]], ["Friends", ["14", "10", "11"]], ["Empty", []]]);
check("a DM that isn't pinned: one entry, whatever the number of categories", labels("user-context", "13"), ["Pin DMs"]);
await press("user-context", "13", "Pin DMs");
check("it opens one window: Add Category, every category in order, with the header menu's items",
    [windows().length, /Pin DMs.*Add Category.*Work.*Edit Category.*Move Down.*Delete Category.*Friends.*Edit Category.*Move Up.*Move Down.*Delete Category.*Empty.*Edit Category.*Move Up.*Delete Category/s.test(shownText())], [1, true]);
await click("Work");
check("a click on a category pins the DM there and closes the window", [data.getCategory("y").channels, last().ids.slice(0, 3), windows().length], [["12", "99", "13"], ["13", "12", "99"], 0]);
check("a pinned DM: Unpin DM, and the categories", labels("user-context", "13"), ["Pin DMs: Unpin DM", "Pin DMs: Categories"]);
Plugin.settings.store.pinOrder = 1;
check("... with the moves in a custom order", [labels("user-context", "12"), labels("user-context", "13")], [["Pin DMs: Unpin DM", "Pin DMs: Move Down", "Pin DMs: Categories"], ["Pin DMs: Unpin DM", "Pin DMs: Move Up", "Pin DMs: Categories"]]);
Plugin.settings.store.pinOrder = 0;
await press("user-context", "13", "Pin DMs: Categories");
check("its window has the categories, and nothing to pin", [/Work.*Friends.*Empty/s.test(shownText()), shownText().includes("Add Category"), nodes(windows()[0]).some(x => x.click && text(x).trim() === "Work")], [true, false, false]);
data.addChannelToCategory("13", "x");
check("a delayed pin cannot add the same DM twice", data.getCategory("x").channels, ["14", "10", "11"]);
const previousDelete = nodes(windows()[0]).find(x => x.click && text(x).trim() === "Delete Category").click;
await click("Move Up");   // the first category has none: this is Friends'
check("Move Up: the window stays, the order is the new one, in the list too", [names(), /Friends.*Work.*Empty/s.test(shownText()), last().ids[0]], [["Friends", "Work", "Empty"], true, "14"]);
C.uiClick(previousDelete, 0);
await settle();
check("a queued delete cannot remove the replacement row", [names(), windows().length], [["Friends", "Work", "Empty"], 1]);
await click("Move Down");
check("Move Down", names(), ["Work", "Friends", "Empty"]);
// Time between clicks that are not a double click.
const clock = Date.now;
let ahead = 0;
Date.now = () => clock() + ahead;
const pause = () => { ahead += 1000; };
pause();
await click("Delete Category", 2);
check("a category without DMs can be deleted, and the change is saved", [names(), saved().length, windows().length], [["Work", "Friends"], 2, 1]);
pause();
await click("Delete Category", 0);
check("deleting the DM's own category unpins it: the window now offers to pin it", [names(), last().ids.includes("13"), shownText().includes("Add Category")], [["Friends"], false, true]);
await click("Edit Category");
check("Edit Category: Vencord's window for it, instead of this one", [windows().length, /Edit Category.*Name.*Color.*Save/s.test(shownText())], [1, true]);
await click("✕");
await press("user-context", "13", "Pin DMs");
await click("Add Category");
check("Add Category: Vencord's window for a new one", [windows().length, /New Category.*Create/s.test(shownText())], [1, true]);
const order = JSON.stringify(windows()[0]);
ok("the chosen colour is left of the swatches, as in Discord's colour picker", order.indexOf("#rrggbb") > 0 && order.indexOf("#rrggbb") < order.indexOf(`"bg":${0x1abc9cff}`));
delayClose = true;
const createClick = nodes(windows()[0]).find(x => x.click && text(x).trim() === "Create").click;
C.uiClick(createClick, 0);
C.uiClick(createClick, 0);
finishClosing();
await settle();
check("the new category has the DM", saved(), [["Friends", ["14", "10", "11"]], ["Pin Category 2", ["13"]]]);
await press("user-context", "13", "Pin DMs: Categories");
pause(); await click("Delete Category", 0);
pause(); await click("Delete Category", 0);
check("without a category: Add Category at once, as before", [saved(), labels("user-context", "13")], [[], ["Pin DMs: Add Category"]]);
await click("✕");
const page = JSON.parse(C.describe()).find(p => p.name === "PinDMs");
check("the plugin's page says that the names aren't in the list yet", [page.options[0].key, String(Plugin.settings.def.headings.hidden()), JSON.stringify(Plugin.settings.def.headings.component()).includes("aren't shown in the DM list yet")], ["headings", "false", true]);

data.createCategory({ id: "shared", name: "First", color: 1, channels: ["10"] });
syncPins();
check("first account", last().ids, ["10"]);
await press("user-context", "10", "Pin DMs: Categories");
check("the first account owns its window", [windows().length, shownText().includes("First")], [1, true]);
held = true;
C.accountsChanged();
await settle();
check("uncertain account clears pins, headers, category menus and editor", [last().ids, headers(), labels("user-context", "10"), windows().length], [[], {}, [], 0]);
held = false;
C.accountsChanged();
check("the confirmed account can draw again", last().ids, ["10"]);
await press("user-context", "10", "Pin DMs: Categories");
const staleDelete = nodes(windows()[0]).find(x => x.click && text(x).trim() === "Delete Category").click;
const oldHeader = nodes(JSON.parse(uiSlots.get("dm-top:10")))[0].click;
const unpinId = (nav, target) => JSON.parse(C.navMenu(nav, target, "")).find(i => i.plugin === "PinDMs" && i.label === "Pin DMs: Unpin DM").id;
const staleUnpin = unpinId("user-context", "810");
Plugin.settings.store.userBasedCategoryList["2"] = [{ id: "shared", name: "Second", color: 1, channels: ["10"] }];
delayClose = true;
flux("READY", { session_id: "other", user: { id: "2", username: "second" }, guilds: [], private_channels: [dm("10", "100")] });
// The old editor still has handlers until the next render.
C.uiClick(staleDelete, 0);
await settle();
check("the second account owns the same slot", headers()["dm-top:10"], "Second[v]");
check("old category window requested closure", closing.length, 1);
const currentUnpin = unpinId("user-context", "810");
check("the new account has its own menu actions", currentUnpin !== staleUnpin, true);
C.menuAction("PinDMs", `user-context|${staleUnpin}`);
C.uiClick(staleDelete, 0);
C.uiClick(oldHeader, 0);
finishClosing();
await settle();
check("no category window from the first account", windows().length, 0);
check("an old delete cannot affect a matching category on either account", [names(), saved()], [["Second"], [["First", ["10"]]]]);
check("a delayed unpin cannot remove the second account's pin", last().ids, ["10"]);
check("old header click cannot collapse the new account's category", !!data.getCategory("shared")?.collapsed, false);
await press("user-context", "10", "Pin DMs: Categories");
C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: "other" } }));
await settle();
check("a pending reconnect hides the account's window and pins", [windows().length, last().ids, headers()], [0, [], {}]);
flux("RESUMED", {});
await settle();
check("a confirmed reconnect restores the pins only", [windows().length, last().ids, headers()["dm-top:10"]], [0, ["10"], "Second[v]"]);
await press("user-context", "10", "Pin DMs: Categories");
delayClose = true;
flux("RESUMED", {});  // the outgoing resume was missed after a switch
check("a resume of unknown ownership closes the editor", closing.length, 1);
finishClosing();
await settle();
check("unknown resume cannot restore pins", [windows().length, last().ids, headers()], [0, [], {}]);
flux("READY", { session_id: "again", user: { id: "2", username: "second" }, guilds: [], private_channels: [dm("10", "100")] });
await settle();
check("a fresh confirmation restores the second account", headers()["dm-top:10"], "Second[v]");

for (const id of ["15", "16"]) {
    flux("CHANNEL_CREATE", { id, type: 3, name: "Group " + id, recipient_ids: [] });
    data.addChannelToCategory(id, "shared");
}
syncPins();
await settle();
const firstGroup = unpinId("gdm-context", "15"), nextGroup = unpinId("gdm-context", "16");
C.menuAction("PinDMs", `gdm-context|${firstGroup}`);
check("a previous group's Unpin is ignored", data.getCategory("shared").channels, ["10", "15", "16"]);
C.menuAction("PinDMs", `gdm-context|${nextGroup}`);
check("the new action unpins only the selected chat", data.getCategory("shared").channels, ["10", "15"]);

// Import replaces the saved value directly, even while the old menu is open.
// Reuse both the category and DM IDs. A stale action could otherwise look valid.
{
    const beforeImport = unpinId("user-context", "810");
    const imported = {
        "1": [{ id: "shared", name: "One imported", color: 2, channels: ["11"] }],
        "2": [{ id: "shared", name: "Two imported", color: 3, channels: ["10", "16"] }],
    };
    const key = "PinDMs.userBasedCategoryList";
    stored.set(key, JSON.stringify(imported));
    C.menuAction("PinDMs", `user-context|${beforeImport}`);
    await settle();
    check("old menu cannot undo either account's import", JSON.parse(stored.get(key)), imported);
    check("refresh uses the imported pins without restarting", [names(), last().ids.slice().sort()], [["Two imported"], ["10", "16"]]);
    C.menuAction("PinDMs", `user-context|${beforeImport}`);
    check("old action remains retired after refresh", JSON.parse(stored.get(key)), imported);
    const afterImport = unpinId("user-context", "810");
    C.menuAction("PinDMs", `user-context|${afterImport}`);
    imported["2"][0].channels = ["16"];
    check("new menu edits the imported list only", JSON.parse(stored.get(key)), imported);
}

C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
await settle();
check("logout drops pins immediately", [last().ids, headers()], [[], {}]);
enabled = false;
C.sync();
await settle();
check("stopped: no pins, no headers", [last(), headers()], [{ ids: [], custom: false }, {}]);

const afterStop = sent.length;
C.settingChanged("PinDMs", "pinOrder");
check("a setting cannot bring back stopped pins", sent.length, afterStop);

// Native: the slot is drawn above the row, after Phoenix's render, and only while one is set.
const row = fs.readFileSync(path.join(R, "ui/dm_row.cpp"), "utf8");
const inject = fs.readFileSync(path.join(R, "ui/ui_inject.cpp"), "utf8");
check("dm_row: the render first, then the slot on its AnyElement, only where the list made room",
    /u64 r = g_row_orig\(PASS8\);[\s\S]{0,200}g_heights_on\.load[\s\S]{0,120}if \(h > 0\) ui_inject_dm\(\(void\*\)a1, channel\);/.test(row), true);
check("dm_row: a slot's fixed height added to its row's declared height",
    [/g_key_extra\[keys\[i\]\] = \(uint32_t\)\(h \* 4 \+ 0\.5f\)/.test(row), /uint32_t\* h = \(uint32_t\*\)\(e \+ 0x10\);/.test(row)], [true, true]);
check("ui_inject: dm-top slots counted, drawn before the row",
    [/name\.rfind\("dm-top:", 0\) == 0 && had != \(node != nullptr\)\) g_dm_slots \+= node \? 1 : -1;/.test(inject),
     /if \(g_dm_slots\.load\(\) <= 0 \|\| !channel\) return;[\s\S]{0,200}decorate\(sret, name, nullptr\);/.test(inject)], [true, true]);

done();
