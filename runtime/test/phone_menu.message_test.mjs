// Plugins' entries in the long-press sheet of a message (runtime/host/*/menu.message.js), from their normal
// files, against a copy of Discord's sheet (phone_discord.mjs).
import { startPhone } from "./phone.mjs";
import { TEXTS, makeDiscord, others } from "./phone_discord.mjs";
import { React } from "./phone_react.mjs";
import { api } from "./phone_http.mjs";
import { check, done, ok } from "./harness.mjs";

const SHEET = "modules/messages/native/long_press/LongPressMessageActionSheet.tsx";
const channel = { id: "20", guild_id: "30", type: 0 };
// A MessageRecord of Discord's: its own names, dates as objects, and things that must not get to plugins.
const record = (id, content, more = {}) => ({
    id, channel_id: "20", content, type: 0, flags: 0, state: "SENT", nonce: "secret-nonce", timestamp: new Date("2026-01-01T00:00:00Z"), editedTimestamp: null,
    author: { id: "7", username: "someone", globalName: "Some One", email: "secret@example.com", phone: "secret", getAvatarURL() { } },
    attachments: [], embeds: [], mentions: ["8"], mentionRoles: [], reactions: [], stickerItems: [], messageReference: null, messageSnapshots: [],
    interactionData: { token: "secret-token" }, isEdited() { }, ...more,
});
const start = async (plugins, options = {}) => {
    const d = makeDiscord(options.discord);
    const p = await startPhone({ reads: true, plugins, discord: { ...d.files, ...options.files }, system: Object.fromEntries(Object.entries(others()).filter(([id]) => !options.real?.includes(id))) });
    return { d, p, show: (message, key = "MessageLongPressActionSheet") => d.show(p, SHEET, { message, channel }, key) };
};

{   // ---- an entry, its place, its look, and what a tap does ----
    const { d, p, show } = await start(["viewRaw", "quickMention", "translate"]);
    check("found with Discord's sheet", p.state("menu.message"), "yes");
    const root = await show(record("100", "hello"));
    const groups = d.labels(root);
    check("a group of its own, above Delete", [groups.length, groups[0], groups[1], groups[3]], [4, ["Reply"], ["Copy Text", "Copy Message Link"], ["Delete Message"]]);
    check("the entries", [...groups[2]].sort(), ["Copy Raw", "Quick Mention", "Translate", "View Raw"]);
    check("one is Discord's row with Discord's icon", root.all("Row").filter(r => r.props.label === "Translate").map(r => [r.props.variant, r.children.map(c => [c.type, c.props.name])]), [["default", [["Icon", "Language"]]]]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- what a plugin sees ----
    const { p, show } = await start([]);
    let seen;
    p.C.plugins.push({ name: "Spy", started: true });
    const real = p.C.messageMenu;
    p.C.messageMenu = (name, json) => { seen = json; return real(name, json); };
    await show(record("100", "text", {
        embeds: [{ id: "embed_1", type: "rich", rawTitle: "T", rawDescription: "D", image: { url: "u", proxyURL: "p", width: 1, height: 2, srcIsAnimated: false }, fields: [{ rawName: "n", rawValue: "v", inline: true }] }],
        reactions: [{ emoji: { id: null, name: "x" }, count: 2, me: true }], webhookId: "9", messageReference: { channel_id: "20", message_id: "99" },
        messageSnapshots: [{ message: { content: "forwarded", attachments: [{ id: "1", filename: "a.txt", size: 3, url: "https://cdn/a.txt" }] } }],
    }));
    const m = JSON.parse(seen);
    check("Discord's names for the fields", [m.id, m.channel_id, m.guild_id, m.content, m.timestamp, m.author, m.webhook_id, m.message_reference],
        ["100", "20", "30", "text", "2026-01-01T00:00:00.000Z", { id: "7", username: "someone", global_name: "Some One" }, "9", { channel_id: "20", message_id: "99" }]);
    check("embeds as Discord sent them", m.embeds, [{ type: "rich", title: "T", description: "D", image: { url: "u", proxy_url: "p", width: 1, height: 2 }, fields: [{ name: "n", value: "v", inline: true }] }]);
    check("reactions and what was forwarded", [m.reactions, m.message_snapshots[0].message.attachments[0].filename], [[{ count: 2, me: true, emoji: { id: null, name: "x" } }], "a.txt"]);
    ok("nothing of interactions, the nonce, or private fields of the author", !seen.includes("secret"));
}
{   // ---- the message that was pressed, whatever happens after ----
    const { d, p, show } = await start(["copyFileContents"]);
    const acts = [];
    p.C.plugins.find(x => x.name === "CopyFileContents").contextMenus.message = (children, { message }) =>
        children.push(p.C.h("MenuItem", { id: "who", label: `For ${message.content}`, action: () => acts.push(message.id) }));
    const first = record("1", "first"), second = record("2", "second");
    const a = await show(first);
    // New messages arrive and Discord draws the sheet again.
    p.C.storeFeed("MESSAGE_CREATE", { id: "3", channel_id: "20", content: "new", author: { id: "7", username: "x" } });
    d.redrawMessageSheet();
    check("the sheet still shows the first", d.labels(a)[2], ["For first"]);
    // Another menu is built meanwhile (a second sheet over this one). The runtime now has its actions.
    const b = await d.show(p, SHEET, { message: second, channel }, "Second");
    check("the second sheet", d.labels(b)[2], ["For second"]);
    d.press(a, "For first");
    await p.settle();
    d.press(b, "For second");
    await p.settle();
    check("each acts on its own message", acts, ["1", "2"]);
}
{   // ---- a plugin that goes off while the sheet is open ----
    const { d, p, show } = await start(["copyFileContents", "quickMention"]);
    let ran = 0;
    p.C.plugins.find(x => x.name === "CopyFileContents").contextMenus.message = c => c.push(p.C.h("MenuItem", { id: "x", label: "X", action: () => ran++ }));
    const root = await show(record("1", "a"));
    p.setPlugin("CopyFileContents", false);
    await show(record("2", "b"));   // the runtime builds another menu
    d.press(root, "X");
    await p.settle();
    check("its entry does nothing any more", ran, 0);
}
{   // ---- submenus, switches, choices, disabled and plain entries ----
    const { d, p, show } = await start(["copyFileContents"]);
    const h = p.C.h, state = { on: false, mode: "a", did: [] };
    p.C.plugins.find(x => x.name === "CopyFileContents").contextMenus.message = c => c.push(
        h("MenuItem", { id: "sub", label: "More", icon: "Eye" },
            h("MenuCheckboxItem", { id: "sw", label: "Switch", checked: state.on, action: () => { state.on = !state.on; } }),
            h("MenuItem", { id: "deep", label: "Deeper" }, h("MenuItem", { id: "leaf", label: "Leaf", action: () => state.did.push("leaf") }))),
        h("MenuRadioItem", { id: "ra", label: "Mode A", checked: state.mode === "a", action: () => { state.mode = "a"; } }),
        h("MenuRadioItem", { id: "rb", label: "Mode B", checked: state.mode === "b", action: () => { state.mode = "b"; } }),
        h("MenuItem", { id: "off", label: "Off", disabled: true, action: () => state.did.push("off") }),
        h("MenuItem", { id: "info", label: "5 members" }),
        h("MenuItem", { id: "bad", label: "Remove", color: "danger", action: () => state.did.push("bad") }));
    const root = await show(record("1", "a"));
    const row = label => [...root.all("Row"), ...root.all("Switch")].find(r => r.props.label === label);
    check("the rows", d.labels(root)[2], ["More", "Mode A", "Mode B", "Off", "5 members", "Remove"]);
    check("a submenu has an arrow", [row("More").props.arrow, row("Remove").props.arrow], [true, undefined]);
    check("danger is red", row("Remove").props.variant, "danger");
    check("a disabled and a plain one do nothing", [d.press(root, "Off"), d.press(root, "5 members")], ["disabled", "nothing"]);
    const ticks = () => ["Mode A", "Mode B"].map(l => row(l).children.map(c => c.props.name));
    check("the choice has the tick", ticks(), [["CheckmarkLarge"], []]);
    d.press(root, "Mode B");
    check("it moves, and the sheet stays open", [ticks(), d.sheets.length], [[[], ["CheckmarkLarge"]], 1]);

    d.press(root, "More");
    await p.settle();
    check("the submenu opens over it", d.sheets.map(s => s.key), ["MessageLongPressActionSheet", "CINDER-MENU-0"]);
    const sub = d.sheets[1].root;
    check("with its title", [sub.all("Title")[0].children, d.labels(sub)], [["More"], [["Switch", "Deeper"]]]);
    d.press(sub, "Switch");
    check("a switch flips and stays", [state.on, sub.all("Switch")[0].props.value, d.sheets.length], [true, true, 2]);
    d.press(sub, "Deeper");
    await p.settle();
    d.press(d.sheets[2].root, "Leaf");
    await p.settle();
    check("a tap deep inside closes everything and acts", [d.sheets.length, state.did], [0, ["leaf"]]);
}
{   // ---- broken plugins ----
    const { d, p, show } = await start(["copyFileContents", "quickMention", "viewRaw", "translate"]);
    const menus = n => p.C.plugins.find(x => x.name === n).contextMenus;
    menus("CopyFileContents").message = () => { throw Error("the message says: hello"); };
    menus("ViewRaw").message = c => c.push(
        { type: "MenuItem", props: { id: "x", get label() { throw Error("no label"); } } },
        p.C.h("MenuItem", { id: "y", label: Symbol("odd"), action() { } }),
        p.C.h("MenuItem", { id: "z", label: "Still here", action() { throw Error("action"); } }));
    menus("Translate").message = c => { c.length = 0; c.push(null, "text", 5, { props: null }); };
    const root = await show(record("1", "hello"));
    check("only what is broken is left out", d.labels(root)[2].sort(), ["Quick Mention", "Still here"]);
    d.press(root, "Still here");
    await p.settle();
    check("an action that fails closes the sheet as usual", d.sheets.length, 0);
    check("Discord's own rows are all there", d.labels(root).flat().filter(l => !["Still here", "Quick Mention"].includes(l)), ["Reply", "Copy Text", "Copy Message Link", "Delete Message"]);
}
{   // ---- Cinder itself fails: Discord's sheet as it was ----
    const stock = [["Reply"], ["Copy Text", "Copy Message Link"], ["Delete Message"]];
    const { d, p, show } = await start(["quickMention"]);
    const odd = record("1", "a");
    Object.defineProperty(odd, "author", { get() { throw Error("odd"); } });
    check("a message that can't be read", [d.labels(await show(odd)), p.reports.includes("menu-hook")], [stock, true]);
    p.C.messageMenu = () => { throw Error("broken"); };
    check("the runtime throws", d.labels(await show(record("1", "a"))), stock);
    p.C.messageMenu = () => "{nonsense";
    check("the runtime answers nonsense", d.labels(await show(record("1", "a"))), stock);
    p.host.from = () => { throw Error("no engine"); };
    check("the runtime is gone", d.labels(await show(record("1", "a"))), stock);

    const broken = await start(["quickMention"], { files: { "design/components/TableRow/native/TableRowIcon.native.tsx": () => ({ TableRowIcon: ({ IconComponent: I }) => { if (I && !["CopyIcon", "LinkIcon", "TrashIcon", "ReactionIcon"].includes(I.name)) { if (broken?.armed) throw Error("icon"); } return null; } }) } });
    broken.armed = true;
    check("drawing an entry fails", [broken.d.labels(await broken.show(record("1", "a"))).flat().filter(l => l !== undefined), broken.p.reports.includes("draw")], [stock.flat(), true]);
}
{   // ---- not the menu for it ----
    const { d, show } = await start(["quickMention"]);
    check("a message that failed to send has only Discord's rows", d.labels(await show(record("1", "a", { state: "SEND_FAILED" }))), [["Retry"]]);
    const { p } = await start([], { files: { [SHEET]: () => ({ default: 5 }) } });
    check("a module of that name with something else in it", p.state("menu.message"), "missing");
    // A sheet that no longer draws what we know: untouched.
    const other = await start(["quickMention"], { files: { [SHEET]: () => ({ default: () => React.createElement("NewSheet", null, "Reply") }) } });
    check("a sheet with another shape stays as it is", (await other.show(record("1", "a"))).text(), "Reply");
}
{   // ---- Discord loads the sheet and its icons only when they are used ----
    const { d, p, show } = await start(["quickMention"], { discord: { lazy: [SHEET] } });
    check("not missing, just not there yet", p.state("menu.message"), "starting");
    p.discord.fire(60000);
    check("still", p.state("menu.message"), "starting");
    const root = await show(record("1", "a"));
    check("there with the first long press", [p.state("menu.message"), d.labels(root)[2]], ["yes", ["Quick Mention"]]);
}
{   // ---- MessageLogger hides rows of a deleted message ----
    const { d, p, show } = await start(["messageLogger", "quickMention"]);
    // As if the phone had what MessageLogger does in C++: here only its menu counts.
    p.info.plugins.find(x => x.name === "MessageLogger").needs = [];
    p.setPlugin("MessageLogger", true);
    d.full = true;
    const before = await show(record("1", "a"));
    check("a message that is there: every row of Discord's", d.labels(before).filter((_, i) => i !== 2).map(g => g.length), [4, 8, 2]);
    p.C.storeFeed("MESSAGE_CREATE", { id: "2", channel_id: "20", content: "gone", author: { id: "7", username: "x" } });
    p.C.storeFeed("MESSAGE_DELETE", { id: "2", channel_id: "20" });
    const root = await show(record("2", "gone", { pinned: true })), groups = d.labels(root);
    check("deleted: only what still makes sense, and Report and Copy ID", [groups[0], groups[2]], [["Copy Text", "Copy Message Link", "Copy Message ID"], ["Report Message"]]);
    ok("the plugins' own entries are between them", groups.length === 3 && groups[1].includes("Toggle Deleted Highlight") && groups[1].includes("Quick Mention"), JSON.stringify(groups));
    p.setPlugin("MessageLogger", false);
    check("switched off: all are back", d.labels(await show(record("2", "gone"))).filter((_, i) => i !== 2).map(g => g.length), [4, 8, 2]);
    check("its settings say so", [p.info.plugins.find(x => x.name === "MessageLogger").hides, p.info.plugins.find(x => x.name === "QuickMention").hides],
        [["edit", "reply", "forward", "thread", "pin", "delete", "mark-unread", "apps", "bookmark", "reminder"], undefined]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
// drop(name, says, ids): a plugin of that name whose hidesMenuItems is says, and which takes ids out of the menu.
// The next one of the same name takes its place.
const hider = p => (name, says, ids) => {
    for (const old of p.C.plugins) if (old.name.startsWith(`${name} `)) old.started = false;
    const made = p.C.definePlugin({ name: `${name} ${p.C.plugins.length}`, description: "", authors: [], hidesMenuItems: says, contextMenus: { message: c => { for (const g of c) g.props.children = [].concat(g.props.children).filter(i => !ids.includes(i.props.id)); } } });
    made.started = true;
    return { made, listed: JSON.parse(p.C.describe()).find(x => x.name === made.name).hides };
};
{   // ---- what may be hidden, and what can go wrong ----
    const { d, p, show } = await start([]);
    const drop = hider(p);
    d.full = true;
    const gone = async () => { const all = Object.values(TEXTS), left = d.labels(await show(record("1", "a"))).flat(); return all.filter(t => !left.includes(t) && !["Unpin Message", "Bookmark"].includes(t)); };
    drop("A", ["reply", "report", "copy-id"], ["reply", "report", "copy-id"]);
    drop("B", ["pin", "bookmark"], ["pin", "bookmark"]);
    check("what either hides is gone; reporting and ids never", await gone(), ["Reply", "Pin Message", "Remove Bookmark"]);
    drop("B", [], ["pin", "delete"]);
    check("a plugin that doesn't say so hides nothing", [await gone(), await gone()], [["Reply"], ["Reply"]]);
    check("and is told once", p.log.filter(l => l.includes("hidesMenuItems")), ["info [host] menu.message: B 3: pin, delete stays in the menu, because hidesMenuItems doesn't name it"]);
    const keep = TEXTS["5IEsGx"];
    delete TEXTS["5IEsGx"];   // a Discord with another key for it: the row is there, under the old text
    d.full = false;
    d.odd = true;
    const { intl } = p.discord.r("intl/index.native.tsx"), { string } = intl;
    for (const none of [string, () => undefined]) {
        intl.string = none;
        const root = await show(record("1", "a"));
        check("a row whose label isn't found stays, and so does what has no label", [d.labels(root)[0][0], root.all("Hint").length], ["Reply", 1]);
    }
    intl.string = string;
    d.odd = false;
    TEXTS["5IEsGx"] = keep;
    const every = ["reply", "copy-text", "copy-link", "delete"];
    drop("A", every, every);
    check("if nothing would be left, all of it stays", d.labels(await show(record("1", "a"))), [["Reply"], ["Copy Text", "Copy Message Link"], ["Delete Message"]]);
    d.odd = true;
    const root = await show(record("1", "a"));
    check("also if only a hint of Discord's would be left", [d.labels(root).flat().filter(Boolean), root.all("Hint").length], [["Reply", "Copy Text", "Copy Message Link", "Delete Message"], 1]);
    drop("A", every, every.slice(1));
    const some = await show(record("1", "a"));
    check("with one row left it is a menu", [d.labels(some).flat().filter(Boolean), some.all("Hint").length], [["Reply"], 1]);
    d.odd = false;
    p.host.from = (from => (s, id, name, args) => id === "menu.message" ? JSON.stringify({ n: 1, entries: [], hide: 5 }) : from(s, id, name, args))(p.host.from);
    check("nonsense from the runtime: Discord's sheet as it was", [d.labels(await show(record("1", "a"))).flat().length, p.reports.includes("draw")], [4, true]);
}
{
    const { d, p, show } = await start([]);
    hider(p)("A", ["reply"], ["reply"]);
    p.discord.r("intl/index.native.tsx").intl.string = () => { throw Error("intl"); };
    check("Discord's translations fail", [d.labels(await show(record("1", "a"))).flat().length, p.reports.includes("label")], [4, true]);
}
{   // ---- the settings list whatever can hide something ----
    const { d, p, show } = await start([]);
    d.full = true;
    const drop = hider(p), all = ["reply", "pin", "copy-text"];
    const hides = async () => { const left = d.labels(await show(record("1", "a"))).flat(); return ["Reply", "Pin Message", "Copy Text"].filter(t => !left.includes(t)); };
    for (const [name, says, listed, gone] of [
        ["a string", "reply", undefined, []], ["a string with several", "reply,pin,copy-text", undefined, []], ["an object", { reply: true, includes: () => true }, undefined, []], ["a Set", new Set(all), undefined, []],
        ["true", true, undefined, []], ["nothing", undefined, undefined, []], ["an array with other things in it", [["pin"], null, 5, { toString: () => "copy-text" }, "reply", "reply", "report", "no such row"], ["reply"], ["Reply"]]])
        check(`hidesMenuItems is ${name}`, [drop("A", says, all).listed, await hides()], [listed, gone]);
    const ids = ["reply"], { made } = drop("A", ids, all);
    ids.push("pin"); made.hidesMenuItems = all;
    check("changed later: the settings and the menu stay the same", [JSON.parse(p.C.describe()).find(x => x.name === made.name).hides, await hides()], [["reply"], ["Reply"]]);
    const settings = () => JSON.parse(p.C.describe()).map(x => [x.name, x.hides]), broken = name => ({ name, description: "", authors: [], get hidesMenuItems() { throw Error("its own text"); } });
    let error;
    try { p.C.definePlugin(broken("Broken")); } catch (e) { error = e; }
    check("a getter that throws: it is there, hides nothing, and all settings work", [error, settings().find(x => x[0] === "Broken"), settings().length, p.C.hidesRows("Broken")], [undefined, ["Broken", undefined], p.C.plugins.length, []]);
    check("the log has its name, and not what it threw", p.log.filter(l => l.includes("hidesMenuItems can't")), ["warn [Cinder] plugin Broken: hidesMenuItems can't be read, so it hides nothing"]);
    p.C.beginReload();
    let stopped = 0;
    Object.assign(made, { stop() { stopped++; } });
    const again = Object.defineProperties(broken(made.name), { contextMenus: { value: made.contextMenus } });
    p.C.definePlugin(again);
    p.C.endReload();
    again.started = true;
    check("the same in a reload: the old one is stopped, the new one is there and hides nothing", [stopped, p.C.plugins.filter(x => x.name === made.name).map(x => x === again), settings().length, await hides()], [1, [true], p.C.plugins.length, []]);
    const array = ["reply"]; Object.defineProperty(array, 1, { enumerable: true, get() { throw Error("inside"); } });
    p.C.definePlugin({ name: "Inside", description: "", authors: [], hidesMenuItems: array });
    check("the same inside of the array", settings().find(x => x[0] === "Inside"), ["Inside", undefined]);
    check("nothing failed", [p.failed, p.log.filter(l => l.startsWith("error"))], [[], []]);
}
{   // ---- labels in other languages, and labels that two rows have ----
    const { d, p, show } = await start([]);
    d.full = true;
    const drop = hider(p), english = { ...TEXTS }, labels = async more => { d.more = more; return d.labels(await show(record("1", "a"))).flat(); };
    const say = texts => { for (const k of Object.keys(TEXTS)) delete TEXTS[k]; Object.assign(TEXTS, english, texts); };
    drop("A", ["reply", "delete", "bookmark"], ["reply", "delete", "bookmark"]);
    const german = { "5IEsGx": "Antworten", xwMqD7: "Nachricht l\u00f6schen", "+78Pfm": "Nachricht melden", zBoHlf: "Nachrichten-ID kopieren", SvXS1Z: "Lesezeichen entfernen" };
    say(german);
    let left = await labels();
    check("German: the right rows go", [Object.values(german).filter(t => left.includes(t)), left.length], [["Nachricht melden", "Nachrichten-ID kopieren"], 11]);
    const japanese = { "5IEsGx": "\u8fd4\u4fe1", xwMqD7: "\u524a\u9664", SvXS1Z: "\u89e3\u9664" };
    say(japanese);
    left = await labels();
    check("Japanese", [Object.values(japanese).filter(t => left.includes(t)), left.length], [[], 11]);
    say({ xwMqD7: "Report", "+78Pfm": "Report" });
    left = await labels();
    check("deleting and reporting have the same label: both stay", [left.filter(t => t === "Report").length, left.includes("Reply")], [2, false]);
    say({ "5IEsGx": "Reply", rBIGBL: "Reply" });
    check("two rows that aren't protected: both stay", (await labels()).filter(t => t === "Reply").length, 2);
    say({ "39d0Wj": "Reply" });
    check("a row that isn't in this menu has the label: it stays", (await labels()).filter(t => t === "Reply").length, 1);
    say({});
    check("a second row with the label that Cinder doesn't know: both stay", (await labels(["Reply"])).filter(t => t === "Reply").length, 2);
    check("also when it is deeper in the sheet", (await labels([["Reply"]])).filter(t => t === "Reply").length, 1);
    say({ tpxJto: "Bookmark", SvXS1Z: "Bookmark" });
    check("one row with the same label for both of its states is certain", (await labels()).includes("Bookmark"), false);
    say({ "Bse+F/": "Remove Bookmark" });
    check("the label of another row that plugins may hide, and that isn't in this menu", (await labels()).includes("Remove Bookmark"), true);
    say({});
    const { intl } = p.discord.r("intl/index.native.tsx"), { string } = intl;
    intl.string = m => { if (m.key === "zBoHlf") throw Error("intl"); return string(m); };
    check("one label can't be read, so it could be any of them: nothing is hidden", [(await labels()).length, p.reports.includes("label")], [14, true]);
    intl.string = string;
}
{   // ---- every plugin with entries for messages, all on at once ----
    const { folders, runtime } = await import("../host/build.mjs"), { readFileSync, readdirSync } = await import("node:fs");
    const source = f => readdirSync(new URL(`../plugins/${f}/`, import.meta.url)).filter(n => n.startsWith("index.")).map(n => readFileSync(new URL(`../plugins/${f}/${n}`, import.meta.url), "utf8")).join("");
    const { info } = await runtime(folders.filter(f => source(f).includes("contextMenus")));
    const all = info.plugins.filter(p => !p.leftOut && p.menus.some(m => m.startsWith("message"))).map(p => p.folder);
    const { d, p, show } = await start(all);
    const files = [{ id: "1", filename: "a.txt", size: 3, url: "https://cdn.discordapp.com/a.txt", content_type: "text/plain" }, { id: "2", filename: "b.png", size: 3, url: "https://cdn.discordapp.com/b.png", content_type: "image/png", width: 5, height: 5 }];
    p.C.storeFeed("READY", { user: { id: "7", username: "me" }, guilds: [], private_channels: [], session_id: "this-device" });
    const root = await show(record("5", "look https://example.com/x.png <@123456789012345678>", { attachments: files, reactions: [{ emoji: { id: null, name: "x" }, count: 1, count_details: { normal: 1, burst: 0 }, me: false }], embeds: [{ type: "image", url: "https://example.com/x.png", image: { url: "https://example.com/x.png" } }] }));
    const rows = d.labels(root).slice(2, -1).flat();
    ok("none hides a row that its settings don't name", !p.log.some(l => l.includes("hidesMenuItems")), p.log);
    process.stdout.write(`${all.length} plugins on: ${all.join(", ")}\n${rows.length} rows: ${rows.join(" / ")}\n`);
    ok("many entries, and every one a proper row", rows.length >= 10 && rows.every(l => typeof l === "string" && l && !/undefined|object Object/.test(l)), rows.join(", "));
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running"), p.log.filter(l => l.startsWith("error"))], [[], [], []]);
}
{   // ---- an open menu gets what a plugin only has later: WhoReacted ----
    const people = [{ id: "7", username: "ann", global_name: "Ann" }, { id: "8", username: "bob" }];
    let answer = { status: 200, body: people };
    const server = api(({ url }) => /\/reactions\//.test(url) ? answer : { status: 200, body: {} });
    const { d, p, show } = await start(["whoReacted"], { files: server.modules, real: ["rest"] });
    check("requests can be made", p.state("rest"), "yes");
    const asked = () => server.urls().filter(u => /reactions/.test(u)).length;
    const wait = async ms => { for (let i = 0; i < ms / 50; i++) { p.tick(50); await p.settle(); } };
    const liked = id => record(id, "liked", { reactions: [{ emoji: { id: null, name: "x" }, count: 2, me: false }] });
    d.press(await show(liked("100")), "Who Reacted");
    await p.settle();
    const line = () => d.labels(d.sheets.at(-1).root).flat().find(l => /^x 2/.test(l));
    check("at first", line(), "x 2 · loading");
    await wait(300);
    check("the names come by themselves, in the same menu", [line(), d.sheets.length, asked()], ["x 2 · Ann, bob", 2, 1]);
    for (const s of [...d.sheets].reverse()) d.swipe(s.key);
    answer = { status: 500, body: {} };
    d.press(await show(liked("101")), "Who Reacted");
    await p.settle();
    await wait(600);
    check("it can't be loaded: says so, and doesn't try over and over", [line(), asked()], ["x 2 · couldn't load", 2]);
}
done();
