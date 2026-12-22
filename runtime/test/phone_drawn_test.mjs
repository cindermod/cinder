// What plugins add to rows of messages, members, chats and channels: the runtime's halves
// (runtime/host/features) with the client's side that a React Native half uses (react-native/lib/drawn.js).
// Discord's own part is not here: a new half for a client starts from `row` in phone_rows.mjs.
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";
import { client, IDS } from "./phone_rows.mjs";
import { drawn } from "../host/react-native/lib/drawn.js";

const text = a => a && a.parts.map(x => typeof x === "string" ? x : Object.keys(x)[0]).join("|");
const MESSAGE = { id: "10", channel_id: "1", guild_id: "2", content: "hi", author: { id: "5", username: "ann" } };

{   // ---- the pattern, with the header of a message ----
    const p = await client();
    const { addMessageDecoration, removeMessageDecoration } = p.shim("@api/MessageDecorations");
    let calls = 0, word = "one";
    addMessageDecoration("test", ({ message }) => { calls++; return `${word} ${message.author.username}`; });
    const row = p.row("text.messageHeader");
    check("the first time there is nothing, at once", row.get("10", MESSAGE), undefined);
    row.get("11", { ...MESSAGE, id: "11" });
    row.get("10", MESSAGE);
    await p.draw();
    check("then both are drawn again", row.again.splice(0), ["10", "11"]);
    check("with their text", text(row.get("10", MESSAGE)), "one ann");
    check("each was asked once", calls, 2);
    await p.change();
    check("nothing changed: nothing is drawn again", row.again, []);
    word = "two";
    await p.change();
    check("a change reaches every row", [row.again.splice(0), text(row.get("10", MESSAGE))], [["10", "11"], "two ann"]);
    const before = calls;
    for (let i = 0; i < 20; i++) globalThis.__native.requestRedraw();
    p.tick(60); await p.draw();
    check("many changes at once are one", calls - before, 2);
    row.get("10", { ...MESSAGE, author: { id: "6", username: "bob" } });
    await p.draw();
    check("another question for the same row", text(row.get("10", { ...MESSAGE, author: { id: "6", username: "bob" } })), "two bob");
    row.again.length = 0;
    removeMessageDecoration("test");
    await p.change();
    check("gone", [row.again.splice(0).sort(), row.get("11", { ...MESSAGE, id: "11" })], [["10", "11"], undefined]);
}
{   // ---- it stays small, and survives a restart and a plugin that breaks ----
    const p = await client();
    const { addMessageDecoration } = p.shim("@api/MessageDecorations");
    let calls = 0;
    addMessageDecoration("test", ({ message }) => { calls++; return message.id; });
    const row = p.row("text.messageHeader");
    for (let i = 0; i < 3000; i++) row.get(String(i), { ...MESSAGE, id: String(i) });
    await p.draw();
    calls = 0;
    await p.change();
    ok("old rows aren't asked again", calls <= 800, String(calls));
    check("the newest still have their text", text(row.get("2999", { ...MESSAGE, id: "2999" })), "2999");
    p.client = p.startClient(IDS);
    calls = 0;
    await p.change();
    check("a client that is over isn't asked for", calls, 0);

    const q = await client();
    q.C.messageDecoration = () => { throw Error("broken"); };
    q.row("text.messageHeader").get("10", MESSAGE);
    await q.draw();
    check("an error is nothing to draw", q.row("text.messageHeader").get("10", MESSAGE), undefined);
}
{   // ---- a client that is told whether anybody adds anything ----
    const posts = [], again = [];
    let started = 0;
    const row = drawn({ post: (...a) => posts.push(a) }, keys => again.push(...keys), { started: () => started++, onlyWords: true });
    const sent = async () => { await null; return posts.splice(0); }, m = { id: "1" };
    row.get("1", m); row.get("2", m);
    check("it asks at first", await sent(), [["rows", [["1", m], ["2", m]], true]]);
    row.on.answers([["1", { parts: ["a"] }]]);
    row.on.wanted(false);
    check("nobody: what was shown goes, and the runtime forgets", [again, row.get("1", m), await sent(), row.wanted], [["1", "1"], undefined, [["forget", ["1", "2"]]], false]);
    row.on.wanted(true);
    row.get("1", m);
    check("somebody again", [started, await sent()], [1, [["rows", [["1", m]], true]]]);
}
{   // ---- the author's name; pictures in a text ----
    const p = await client();
    p.C.plugins.push({ name: "T", started: true, messageAuthorName: (m, name) => `${name} (${m.author.id})` });
    p.row("text.authorName").get("10", MESSAGE, "Ann");
    await p.draw();
    check("a new name", text(p.row("text.authorName").get("10", MESSAGE, "Ann")), "Ann (5)");
    p.C.plugins.at(-1).messageAuthorName = (m, name) => `${name}?`;
    p.host.from(0, "settings.component", "changed", JSON.stringify(["T", "x"]));
    p.tick(60); await p.draw();
    check("an option of a plugin draws again", text(p.row("text.authorName").get("10", MESSAGE, "Ann")), "Ann?");

    const N = globalThis.__native;
    p.shim("@api/MessageDecorations").addMessageDecoration("test", () => `a${N.iconMarker("icons/X.svg", "", 0xff0000ff, 12, "tip")}b${N.imageMarker("https://x/y.png", 16, 16, 8)}`);
    p.row("text.messageHeader").get("10", MESSAGE);
    await p.draw();
    check("pictures are parts of the text", p.row("text.messageHeader").get("10", MESSAGE).parts,
        ["a", { icon: { path: "icons/X.svg", svg: "", color: 0xff0000ff, size: 12, tip: "tip" } }, "b", { image: { url: "https://x/y.png", width: 16, height: 16, radius: 8 } }]);
    const { addSlotRenderer } = p.shim("cinder/ui"), h = p.C.h;
    addSlotRenderer("message:10", () => h("div", {}, "x ", h("svg", { width: 12, children: [] }), h("b", {}, N.iconMarker("icons/X.svg", "", 0, 0, ""))));
    p.tick(300); await p.draw();
    const words = JSON.stringify(p.sets.filter(x => x[0] === "slot.message").at(-1));
    ok("also in elements, and never as a mark", words.includes('"icon"') && !/[\uE0C1\uE0C2]/.test(words), words);
    check("only from the web", N.imageMarker("file:///x", 1, 1, 0), "");
    p.client.state("image.inline", "missing");
    check("a client that can't draw them gets none", [N.iconMarker("a", "", 0, 0, ""), N.imageMarker("https://x", 1, 1, 0)], ["", ""]);
}
{   // ---- elements below a message, and other places ----
    const p = await client();
    const { addSlotRenderer, removeSlotRenderer } = p.shim("cinder/ui"), h = p.C.h;
    let taps = 0;
    const el = () => h("div", { onClick: () => taps++ }, "hello");
    const SLOTS = { "message:10": ["slot.message", "10"], "message-top:10": ["slot.message", "top:10"], "serverlist-above": ["slot.serverList", "above"],
        "serverlist-in": ["slot.serverList", "in"], "accountpanel-above": ["slot.account", "above"], "settings-footer": ["slot.settingsFooter", "footer"] };
    for (const s of Object.keys(SLOTS)) addSlotRenderer(s, el);
    p.tick(300); await p.draw();
    const last = () => Object.fromEntries(p.sets.splice(0).map(([id, , name, tree]) => [`${id} ${name}`, tree]));
    const got = last();
    check("each place gets its tree", Object.keys(got).sort(), Object.values(SLOTS).map(x => x.join(" ")).sort());
    p.client.from("slot.message", "click", got["slot.message 10"].click);
    check("a tap", taps, 1);
    check("above the text", globalThis.__native.messageTopSlot(), true);
    p.client = p.startClient(IDS);
    for (const id of IDS) p.client.state(id, "yes");
    await p.draw();
    check("a client that starts again gets them again", Object.keys(last()).length, 6);
    for (const s of Object.keys(SLOTS)) removeSlotRenderer(s, el);
    p.tick(300); await p.draw();
    check("empty again", Object.values(last()), Array(6).fill(null));
}
{   // ---- a double tap on a message ----
    const p = await client();
    let event;
    p.C.plugins.push({ name: "T", started: true, onMessageClick(m, channel, e) { event = [m.id, channel.id, e.detail, e.ctrlKey]; e.preventDefault(); } });
    check("Discord's own is stopped", p.client.from("message.click", "click", MESSAGE), { cmds: [], prevented: true });
    check("a double click with Ctrl", event, ["10", "1", 2, true]);
    p.C.plugins.pop();
    check("nobody wants it", p.client.from("message.click", "click", MESSAGE), undefined);
}
{   // ---- lists, with the plugins' normal files ----
    const p = await client({ plugins: ["forceOwnerCrown", "typingTweaks", "roleColorEverywhere"] });
    const ask = async (id, key, ...q) => { p.row(id).get(key, ...q); await p.draw(); return p.row(id).get(key, ...q); };
    p.C.guildOwnerId = id => id === "2" ? "5" : undefined;
    check("the owner's crown", await ask("text.memberRow", "crown", "crown", "2"), "5");
    check("of a server we don't know", await ask("text.memberRow", "crown9", "crown", "9"), undefined);
    p.setPlugin("ForceOwnerCrown", false);
    p.tick(60); await p.draw();
    check("switched off: no crown, without being asked", p.row("text.memberRow").get("crown", "crown", "2"), undefined);

    p.shim("@api/MemberListDecorators").addMemberListDecorator("test", ({ type, user, isOwner }) => `${type} ${user.id} ${isOwner}`);
    check("a member", text(await ask("text.memberRow", "m5", "text", "2", "5", true)), "guild 5 true");
    check("a private chat", text(await ask("text.dmRow", "7", "7", "5")), "dm 5 false");
    p.C.channelById = id => ({ id, guild_id: "2" });
    p.C.plugins.push({ name: "T", started: true, channelListName: (c, name) => `${name}!`, typingDecorate: t => t.toUpperCase(), userColor: (kind, { name }) => kind === "mention" && name === "@ann" ? 0x00ff10 : undefined });
    check("a channel", text(await ask("text.channelRow", "8", "8", "general")), "general!");
    check("rows of both kinds", globalThis.__native.channelListRows(), 3);
    check("the typing text", text(await ask("text.typing", "t", "some", "ann is typing")), "ANN IS TYPING");
    check("several people: TypingTweaks leaves Discord's text while nobody types", await ask("text.typing", "s", "several"), undefined);
    p.C.plugins.at(-1).typingSeveralText = () => "ann, bob and 2 others";
    await p.change();
    check("and a text for them", text(p.row("text.typing").get("s", "several")), "ann, bob and 2 others");
    check("a colour", [await ask("color.user", "@ann", "mention", "", "", "@ann"), await ask("color.user", "@bob", "mention", "", "", "@bob")], ["#00ff10", undefined]);
}
{   // ---- only what a change is about is asked again ----
    const p = await client({ plugins: ["typingIndicator", "roleColorEverywhere"] });
    const C = p.C, asked = [];
    const { addMessageDecoration } = p.shim("@api/MessageDecorations"), { addMemberListDecorator } = p.shim("@api/MemberListDecorators");
    addMessageDecoration("test", ({ message }) => { asked.push(`message ${message.id}`); return "x"; });
    addMemberListDecorator("test", ({ user }) => { asked.push(`member ${user.id}`); return "x"; });
    C.definePlugin({ name: "Rows", description: "", authors: [], required: true, settings: p.shim("@api/Settings").definePluginSettings({ word: { type: 0, description: "x", default: "a" } }),
        channelListName() { }, userColor(kind, { userId }) { asked.push(`colour ${userId}`); },
        messageAuthorName(m) { asked.push(`name ${m.author.id}`); } });
    C.syncOne("Rows");
    const rowName = C.channelListName;
    C.channelListName = (id, ...a) => { asked.push(`channel ${id}`); return rowName(id, ...a); };   // TypingIndicator answers before Rows
    const user = id => ({ id, username: `u${id}` }), member = (id, more) => ({ guild_id: "2", user: user(id), roles: [], nick: null, ...more });
    C.storeFeed("READY", { user: user("7"), session_id: "s", guilds: [{ id: "3", properties: { owner_id: "7" }, roles: [], channels: [{ id: "8", type: 0, name: "elsewhere" }], members: [] }, { id: "2", properties: { owner_id: "7" }, roles: [{ id: "2", name: "all" }, { id: "20", name: "r", color: 1 }], channels: [{ id: "1", type: 0, name: "a" }, { id: "4", type: 0, name: "b" }], members: [member("5"), member("6")] }], private_channels: [], users: [], relationships: [] });
    C.paneChannel("1");
    for (const [id, author] of [["10", "5"], ["11", "6"], ["12", "5"]]) { p.row("text.messageHeader").get(id, { ...MESSAGE, id, author: user(author) }); p.row("text.authorName").get(id, { ...MESSAGE, id, author: user(author) }, "n"); }
    for (const id of ["5", "6"]) { p.row("text.memberRow").get(id, "text", "2", id, false); p.row("color.user").get(id, "message", "2", id, "n"); }
    p.row("color.user").get("none", "typing", "2", null, "n");
    p.row("text.channelRow").get("1", "1", "a");
    const settle = async () => { for (let i = 0; i < 6; i++) { p.tick(100); await p.draw(); } };
    await settle();
    const ALL = ["channel 1", "colour 5", "colour 6", "colour null", "member 5", "member 6", "message 10", "message 11", "message 12", "name 5", "name 6"];
    const after = async f => { asked.length = 0; f(); await settle(); return [...new Set(asked.map(a => a.replace("undefined", "null")))].sort(); };
    const all = await after(() => { globalThis.__native.requestRedraw(); });
    ok("anything may have changed: all of it", ALL.every(a => all.includes(a)) && all.length === ALL.length, JSON.stringify(all));
    for (const [what, value] of [["a promise's value", undefined], ["an event", { type: "x" }], ["a number", 5]]) check(`handed ${what} instead of a name: all`, await after(() => { globalThis.__native.requestRedraw(value); }), ALL);
    const typing = (channel, id) => ({ channel_id: channel, guild_id: "2", user_id: id, member: { user: user(id), roles: [], nick: null } });
    const presence = id => ({ user: { id }, guild_id: "2", status: "idle", client_status: { mobile: "idle" }, activities: [] });
    const NOBODY = ["colour null"];   // whose colour that is isn't known, so any change may be about it
    const FIVE = ["colour 5", "colour null", "member 5", "message 10", "message 12", "name 5"];
    check("typing: rows of channels, and the line of who types", await after(() => C.storeFeed("TYPING_START", typing("1", "5"))), ["channel 1", ...NOBODY]);
    check("typing in another chat: only rows of channels", await after(() => C.storeFeed("TYPING_START", typing("99", "5"))), ["channel 1"]);
    check("typing by somebody never seen before: no row of a message", await after(() => C.storeFeed("TYPING_START", typing("1", "999"))), ["channel 1", ...NOBODY]);
    check("somebody who isn't on screen comes online: nothing", await after(() => C.storeFeed("PRESENCE_UPDATE", presence("999"))), NOBODY);
    check("somebody who is: only theirs", await after(() => C.storeFeed("PRESENCE_UPDATE", presence("5"))), FIVE);
    check("a message elsewhere: nothing", await after(() => C.storeFeed("MESSAGE_CREATE", { ...MESSAGE, id: "90", channel_id: "3", author: user("5") })), []);
    check("a new nickname", await after(() => C.storeFeed("GUILD_MEMBER_UPDATE", member("5", { nick: "Ann" }))), FIVE);
    check("the same again: nothing", await after(() => C.storeFeed("GUILD_MEMBER_UPDATE", member("5", { nick: "Ann" }))), []);
    check("a timeout", await after(() => C.storeFeed("GUILD_MEMBER_UPDATE", member("5", { nick: "Ann", communication_disabled_until: "2099-01-01T00:00:00Z" }))), FIVE);
    check("a role of your own: all", await after(() => C.storeFeed("GUILD_MEMBER_UPDATE", member("7", { roles: ["20"] }))), ALL);
    check("connected again, without servers: all", await after(() => C.storeFeed("READY", { user: user("7"), session_id: "s", guilds: [], private_channels: [], users: [], relationships: [] })), ALL);
    check("other roles", await after(() => C.storeFeed("GUILD_MEMBER_UPDATE", member("5", { nick: "Ann", roles: ["20"] }))), FIVE);
    check("another name", await after(() => C.storeFeed("USER_UPDATE", { id: "5", username: "u5", global_name: "Anna" })), FIVE);
    check("your own devices", await after(() => C.storeFeed("SESSIONS_REPLACE", [{ session_id: "s", status: "online", client_info: { client: "web" } }])), NOBODY);
    for (const [name, f] of [
        ["the colour of a role", () => C.storeFeed("GUILD_ROLE_UPDATE", { guild_id: "2", role: { id: "20", name: "r", color: 5 } })],
        ["a blocked user", () => C.storeFeed("RELATIONSHIP_ADD", { id: "6", type: 2, user: user("6") })],
        ["another owner", () => C.storeFeed("GUILD_UPDATE", { id: "2", owner_id: "5" })],
        ["a plugin's option", () => { C.plugins.find(x => x.name === "Rows").settings.store.word = "b"; }],
        ["a plugin that stops", () => { globalThis.__native.pluginEnabled = n => n !== "TypingIndicator"; C.syncOne("TypingIndicator"); }],
    ]) check(`${name}: all`, await after(f), ALL);
    check("the same option again: nothing", await after(() => { C.plugins.find(x => x.name === "Rows").settings.store.word = "b"; }), []);
    check("a chat of another server is open: the colours too", await after(() => C.paneChannel("8")), ["channel 1", "colour 5", "colour 6", ...NOBODY]);
    await after(() => C.paneChannel("1"));
    check("another chat of the same server: rows of channels, and who types", await after(() => C.paneChannel("4")), ["channel 1", ...NOBODY]);
    check("another name of a channel: all", await after(() => C.storeFeed("CHANNEL_UPDATE", { id: "4", guild_id: "2", type: 0, name: "c" })), ALL);
    check("the same channel again: nothing", await after(() => C.storeFeed("CHANNEL_UPDATE", { id: "4", guild_id: "2", type: 0, name: "c" })), []);
    check("a channel is muted", await after(() => C.storeFeed("USER_GUILD_SETTINGS_UPDATE", { guild_id: "2", channel_overrides: [{ channel_id: "1", muted: true }] })), ["channel 1"]);
    check("both at once", await after(() => { C.storeFeed("PRESENCE_UPDATE", presence("5")); C.paneChannel("1"); }), ["channel 1", ...FIVE]);
    check("very many people at once: all", await after(() => { for (let i = 0; i < 300; i++) C.storeFeed("PRESENCE_UPDATE", presence(String(5000 + i))); }), ALL);
    check("nothing went wrong", p.log.filter(l => l.startsWith("error")), []);
}
{   // ---- an open menu ----
    const p = await startPhone({ client: ["menu.message", "gateway.events"] });
    for (const id of ["menu.message", "gateway.events"]) p.client.state(id, "yes");
    p.client.from("menu.message", "entries", MESSAGE);
    const asked = async f => { p.sent.length = 0; f(); for (let i = 0; i < 6; i++) { p.tick(100); await p.settle(); } return p.sent.filter(s => s[1] === "again").length; };
    await asked(() => { });
    check("isn't built again for a status or for somebody who types", [await asked(() => p.C.storeFeed("PRESENCE_UPDATE", { user: { id: "5" }, status: "idle", client_status: {}, activities: [] })), await asked(() => { globalThis.__native.requestRedraw("text.channelRow"); })], [0, 0]);
    check("but when a plugin asks for it", [await asked(() => { globalThis.__native.requestRedraw(); }), await asked(() => { globalThis.__native.requestRedraw("menu.message"); })], [1, 1]);
}
done();
