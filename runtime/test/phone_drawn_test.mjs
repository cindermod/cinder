// What plugins add to rows of messages, members, chats and channels: the runtime's halves
// (runtime/host/features) with the client's side that a React Native half uses (react-native/lib/drawn.js).
// Discord's own part is not here: a new half for a client starts from `row` below.
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";
import { drawn } from "../host/react-native/lib/drawn.js";

const IDS = ["text.messageHeader", "text.authorName", "image.inline", "slot.message", "message.click",
    "text.memberRow", "text.dmRow", "text.channelRow", "text.typing", "color.user", "slot.serverList", "slot.account", "slot.settingsFooter",
    "gateway.events"];   // the plugins below need it
// A phone whose client has these features, and a row for each: row(id).get(key, ...question) is what a half calls
// while Discord draws; row(id).again has the keys to draw again.
async function client(options) {
    const p = await startPhone({ client: IDS, ...options });
    for (const id of IDS) p.client.state(id, "yes");
    const rows = new Map();
    p.row = id => {
        if (!rows.has(id)) {
            const again = [];
            rows.set(id, { again, ...drawn({ post: (name, ...args) => p.client.from(id, name, ...args) }, keys => again.push(...keys)) });
        }
        return rows.get(id);
    };
    p.draw = async () => {   // everything on its way arrives
        await p.settle();
        for (const [id, name, ...args] of p.sent.splice(0)) if (name === "answers") p.row(id).on.answers(...args); else if (name === "set") p.sets.push([id, name, ...args]);
    };
    p.sets = [];
    p.change = async () => { globalThis.__native.requestRedraw(); p.tick(60); await p.draw(); };
    await p.draw();
    return p;
}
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
done();
