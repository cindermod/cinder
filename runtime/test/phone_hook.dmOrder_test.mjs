// PinDMs' normal file on a phone: react-native/hook.dmOrder.js on the small Discord of phone_lists.mjs, with the menu
// of a chat, the plugin's window and the menu of a category.
import { startPhone } from "./phone.mjs";
import { makeLists } from "./phone_lists.mjs";
import { others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const USERS = Object.fromEntries(["1", "12", "13", "14", "15", "16"].map(id => [id, { id, username: `u${id}` }]));
const chat = (n, more) => ({ id: `10${n}`, users: [`1${n}`], name: `u1${n}`, ...more });
const CHATS = () => [chat(2), chat(3), chat(4, { favorite: true }), chat(5), chat(6)];   // newest first
const category = (id, name, channels, more) => ({ id, name, color: 0xff0000, channels, collapsed: false, ...more });

async function start(lists, categories, options = {}) {
    const p = await startPhone({ discord: lists.files, plugins: ["pinDms"], system: others(), settings: { PinDMs: { userBasedCategoryList: { 1: categories }, ...options.settings } } });
    p.event = (type, d) => { const f = JSON.stringify({ op: 0, t: type, d }); const r = p.C.intercept(type, f); p.C.flux(type, r && r !== "DROP" ? r : f); };
    p.event("READY", { user: USERS[1], users: Object.values(USERS), relationships: [], session_id: "s", guilds: [], merged_members: [],
        private_channels: lists.state.dms.map((d, i) => ({ id: d.id, type: 1, recipient_ids: d.users, last_message_id: String(900 - i) })) });
    p.next = async () => { for (let i = 0; i < 3; i++) { p.tick(300); await p.settle(); } };
    await p.next();
    return p;
}
// The rows from the top: the names of chats, and [titles].
const rows = root => root.all("List")[0].children.map(c => c.type === "View" && c.props.style?.height ? `[${root.text([c])}]` : root.text([c]).split("|")[0]);

for (const list of ["Fast", "Flash", "Legend"]) {   // ---- each of Discord's lists ----
    const lists = makeLists({ users: USERS, dms: CHATS(), list });
    const own = JSON.stringify(lists.state.dms);
    const p = await start(lists, [category("a", "Friends", ["106", "103"]), category("b", "Work", ["105", "999"]), category("c", "Empty", [])]);
    check(`${list}: it runs`, [p.status("PinDMs").started, p.state("hook.dmOrder")], [true, "yes"]);
    const root = lists.show(p, "dms");
    check("favorites first, then each category newest first, then the others", rows(root), ["u14", "[Friends]", "u13", "u16", "[Work]", "u15", "u12"]);
    check("Discord's own data isn't touched", JSON.stringify(lists.state.dms), own);
    check("a title is as high as a row", root.all("View").filter(v => v.props.style?.height === 52).length, 2);

    const title = name => root.all("Pressable").find(b => root.text([b]) === name);
    title("Friends").props.onPress();
    await p.next();
    check("a tap folds the category", rows(root), ["u14", "[Friends]", "[Work]", "u15", "u12"]);
    title("Friends").props.onPress();
    await p.next();
    check("and unfolds it", rows(root).length, 7);
    if (list !== "Fast") continue;

    title("Work").props.onLongPress();
    await p.next();
    const menu = lists.discord.sheets.at(-1).root;
    ok("a long press opens its menu", ["Edit Category", "Move Up", "Delete Category"].every(l => lists.discord.labels(menu).flat().includes(l)), JSON.stringify(lists.discord.labels(menu)));
    lists.discord.press(menu, "Move Up");
    await p.next();
    check("moved up", rows(root), ["u14", "[Work]", "u15", "[Friends]", "u13", "u16", "u12"]);

    // A message in a pinned chat: Discord sorts, and the category follows.
    lists.state.dms = [chat(6), ...CHATS().slice(0, 4)];
    p.event("MESSAGE_CREATE", { id: "2000", channel_id: "106", type: 0, content: "hi", author: USERS[16] });
    lists.redrawChats();
    await p.next();
    check("a new message moves a chat within its category", rows(root), ["u14", "[Work]", "u15", "[Friends]", "u16", "u13", "u12"]);

    // From the menu of a chat.
    lists.discord.channels["102"] = { id: "102", type: 1, name: "u12", isPrivate: () => true, isDM: () => true, isGroupDM: () => false, isThread: () => false, recipients: ["12"], getRecipientId: () => "12" };
    p.setPlugin("PinDMs", false);
    await p.next();
    check("switched off: Discord's order", rows(root), ["u14", "u16", "u12", "u13", "u15"]);
    p.setPlugin("PinDMs", true);
    await p.next();
    check("on again: the pins are still there", rows(root).slice(0, 3), ["u14", "[Work]", "u15"]);
}
{   // ---- scrolling: a row is a title, then a chat, then a title ----
    const dms = Array.from({ length: 40 }, (_, i) => ({ id: `${200 + i}`, users: ["12"], name: `c${i}` }));
    const lists = makeLists({ users: USERS, dms, visible: 6 });
    const p = await start(lists, [category("a", "A", dms.slice(0, 5).map(d => d.id)), category("b", "B", dms.slice(5, 9).map(d => d.id))]);
    const root = lists.show(p, "dms"), all = [];
    for (let at = 0; at < 42; at += 1) { lists.scroll("dms", at); all.push(rows(root)[0]); }
    check("every row is what it should be", all.slice(0, 13), ["[A]", "c0", "c1", "c2", "c3", "c4", "[B]", "c5", "c6", "c7", "c8", "c9", "c10"]);
    check("nothing twice, nothing missing", new Set(all).size, 42);
}
{   // ---- custom order, all chats pinned, a chat that is closed ----
    const lists = makeLists({ users: USERS, dms: CHATS() });
    const p = await start(lists, [category("a", "All", ["105", "102", "777", "106", "103"])], { settings: { pinOrder: 1 } });
    const root = lists.show(p, "dms");
    check("in the user's order", rows(root), ["u14", "[All]", "u15", "u12", "u16", "u13"]);
    lists.state.dms = lists.state.dms.filter(d => d.id !== "105");
    p.event("CHANNEL_DELETE", { id: "105", type: 1 });
    lists.redrawChats();
    await p.next();
    check("a closed one goes, its title stays", rows(root), ["u14", "[All]", "u12", "u16", "u13"]);
}
{   // ---- a chat that is one of Discord's favorites stays there ----
    const lists = makeLists({ users: USERS, dms: CHATS() });
    const p = await start(lists, [category("a", "Fav", ["104"]), category("b", "Both", ["104", "102"])]);
    check("and a category with nothing else has no title", rows(lists.show(p, "dms")), ["u14", "[Both]", "u12", "u13", "u15", "u16"]);
}
{   // ---- another Discord ----
    const PATH = "modules/main_tabs_v2/native/tabs/messages/";
    const lists = makeLists({ users: USERS, dms: CHATS(), files: { [`${PATH}items/MessagesItemChannel.tsx`]: () => ({ MessagesItemChannelFast: {} }) } });
    const p = await start(lists, [category("a", "Friends", ["106"])]);
    check("rows that can't be hooked: it says so", [p.state("hook.dmOrder"), p.status("PinDMs").state], ["missing", "no"]);
    const l2 = makeLists({ users: USERS, dms: CHATS() });
    const make = l2.files[`${PATH}useMessagesData.tsx`];
    l2.files[`${PATH}useMessagesData.tsx`] = (...a) => { const e = make(...a), use = e.default; return { ...e, default: () => ({ ...use(), channels: new Set() }) }; };
    l2.files[`${PATH}Messages.tsx`] = r => ({ default: () => `kept: ${r(`${PATH}useMessagesData.tsx`).default().channels.size === 0}` });
    const q = await start(l2, [category("a", "Friends", ["106"])]);
    check("data of another kind goes through as it is", [l2.show(q, "dms").text(), q.reports.filter(r => r === "dm-order").length], ["kept: true", 1]);
}
done();
