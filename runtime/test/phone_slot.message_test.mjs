// What plugins put above and below messages in Discord's React Native client
// (runtime/host/react-native/slot.message.js, lib/blocks.js), with plugins from their normal files.
import { startPhone } from "./phone.mjs";
import { makeChat, message, N, R } from "./phone_chat.mjs";
import { others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const start = async ({ system, ...options } = {}, chatOptions) => {
    const chat = makeChat(chatOptions);
    const p = await startPhone({ reads: true, system: others(system), ...options, discord: chat.files });
    p.next = async (ms = 300) => { for (let i = 0; i < 4; i++) { p.tick(ms); await p.settle(); p.discord.fire(30); } };
    // The runtime's stores know the messages from the gateway.
    p.know = (channel, ...list) => {
        p.C.selectedChannelId = () => channel.id;
        const { ChannelStore, SelectedChannelStore, MessageStore } = p.shim("cinder/stores");
        SelectedChannelStore.getChannelId = () => channel.id;
        const get = ChannelStore.getChannel;
        ChannelStore.getChannel = id => id === channel.id ? channel : get(id);
        MessageStore.getMessages = () => ({ toArray: () => list });
        MessageStore.getMessage = MessageStore.getRawMessage = (c, id) => list.find(m => m.id === id);
    };
    return { p, chat };
};
const CHANNEL = { id: "1", type: 0, guild_id: "2", name: "general", isPrivate: () => false, isDM: () => false, isGroupDM: () => false };
const plain = nodes => typeof nodes === "string" ? nodes : (nodes ?? []).map(n => n.type === "text" ? n.content : n.type === "link" ? `[${plain(n.content)}]` : n.type === "strong" ? `*${plain(n.content)}*` : `<${n.type} ${plain(n.content)}>`).join("");
const link = nodes => (nodes ?? []).flatMap(n => n.type === "link" ? [n] : Array.isArray(n.content) ? link(n.content) : []);

{   // ---- Translate: from the menu to the text below the message, and Dismiss ----
    const answers = [];
    const { p, chat } = await start({ plugins: ["translate"], system: { fetch: { start: (...a) => { answers.push(a); return true; } } } });
    const raw = { id: "10", channel_id: "1", guild_id: "2", content: "hallo", author: { id: "5", username: "ann" } };
    p.know(CHANNEL, raw, { ...raw, id: "11", content: "du" });
    const ann = message("10", { content: "hallo" }), more = message("11", { content: "du" });
    chat.open(p, "1", [ann, more]);
    await p.next();
    check("ready", p.state("slot.message"), "yes");
    check("nothing yet", [plain(chat.row("10").content), chat.sent.length], ["hallo", 1]);
    const { add } = JSON.parse(p.C.messageMenu("Translate", JSON.stringify(raw)));
    p.C.menuAction("Translate", add[0].id);
    await p.settle();
    ok("it asked the translator", answers.length === 1, JSON.stringify([add, answers]));
    const [id] = answers[0];
    p.host.from(0, "fetch", "done", JSON.stringify([id, 200, "", "{}", btoa(JSON.stringify({ translation: "hello", sourceLanguage: "de" }))]));
    await p.next();
    check("below the text, small print as subtext", plain(chat.row("10").content), "hallo\nhello\n<subtext (translated from German - [Dismiss])>");
    check("only on that one", [plain(chat.row("11").content), chat.sent.at(-1)], ["du", ["10"]]);
    chat.set([ann, more]);
    check("Discord's own copy of the text isn't changed", [ann.content, chat.screen().manager.getPreviousRows()[1].message.content.length > 1], ["hallo", true]);
    const [dismiss] = link(chat.row("10").content);
    ok("a tap that Discord doesn't know", dismiss.target.action === "cinder" && dismiss.target.url === undefined, JSON.stringify(dismiss));
    chat.tap("handleTapLink", { data: { ...dismiss.target, messageId: "10" } });
    await p.next();
    check("Dismiss takes it away, Discord sees nothing of the tap", [plain(chat.row("10").content), chat.log], ["hallo", []]);
    chat.tap("handleTapLink", { data: { url: "https://discord.com", messageId: "10" } });
    check("Discord's links are Discord's", chat.log, [["link", { url: "https://discord.com", messageId: "10" }]]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- MessageLinkEmbeds: a preview is an embed ----
    const { p, chat } = await start({ plugins: ["messageLinkEmbeds"] });
    const ID = "123456789012345678", linked = { id: ID, channel_id: ID, guild_id: "2", content: "see **this**", timestamp: "2026-01-01T10:00:00Z", author: { id: "80351110224678912", username: "bob", global_name: "Bob", avatar: "abc" },
        attachments: [{ id: "1", filename: "a.png", content_type: "image/png", url: "https://cdn.discordapp.com/a.png", width: 800, height: 400 }, { id: "2", filename: "b.zip", size: 2048, url: "https://cdn.discordapp.com/b.zip" }], embeds: [] };
    const raw = { id: "10", channel_id: "1", guild_id: "2", content: `https://discord.com/channels/${ID}/${ID}/${ID}`, author: { id: "5", username: "ann" } };
    p.know(CHANNEL, raw);
    const { ChannelStore, GuildStore, MessageStore, UserStore, PermissionStore } = p.shim("@webpack/common");
    const channel = { ...CHANNEL, id: ID, name: "news" }, known = ChannelStore.getChannel;
    ChannelStore.getChannel = id => id === ID ? channel : known(id);
    PermissionStore.can = () => true;
    GuildStore.getGuild = id => ({ id, icon: "def" });
    UserStore.getUser = () => undefined;
    const get = MessageStore.getMessage;
    MessageStore.getMessage = MessageStore.getRawMessage = (c, id) => id === ID ? linked : get(c, id);
    const own = message("10", { content: raw.content, embeds: [{ id: "e1", type: "link", url: "https://x" }] });
    chat.open(p, "1", [own]);
    await p.next();
    const { embeds, content } = chat.row("10");
    check("after Discord's own embed; the text stays", [embeds.length, embeds[0].id, plain(content)], [2, "e1", raw.content]);
    const e = embeds[1];
    check("the author, with the time", [e.author.iconURL, /^bob \d/.test(e.author.name)], ["https://cdn.discordapp.com/avatars/80351110224678912/abc.png?size=32", true]);
    check("where it is", e.footer, { text: "Server - #news", content: "Server - #news", iconURL: "https://cdn.discordapp.com/icons/2/def.png?size=32" });
    ok("the text and the file", /^see this\n?/.test(plain(e.description).replace(/\*/g, "")) && /b\.zip \(2\.0 KB\)/.test(plain(e.description)), plain(e.description));
    check("the picture", [e.image, e.images.length], [{ url: "https://cdn.discordapp.com/a.png", proxyURL: "https://cdn.discordapp.com/a.png", width: 400, height: 200 }, 1]);
    check("in Discord's colours, with all that a native embed must have", [e.backgroundColor, e.type, e.spoiler, e.fields, typeof e.id], ["dark embedBackgroundColor", "rich", "", [], "string"]);
    chat.tap("handleTapImage", { id: "10", type: "embed", index: 1, embedIndex: 0 });
    check("Discord doesn't look for our picture", chat.log, []);
    chat.tap("handleTapImage", { id: "10", type: "embed", index: 0 });
    check("but for its own", chat.log, [["image", "https://x"]]);
    chat.theme = "light";
    chat.set([message("10", { ...own })]);
    check("another theme", chat.row("10").embeds[1].backgroundColor, "light embedBackgroundColor");
    p.setPlugin("MessageLinkEmbeds", false);
    await p.next();
    check("switched off", chat.row("10").embeds.length, 1);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- above and below, edits, deletes, another channel, a restart ----
    const { p, chat } = await start();
    const { addSlotRenderer, removeSlotRenderer } = p.shim("cinder/ui"), h = p.C.h;
    let taps = 0;
    const top = () => h("div", {}, h("p", {}, "old one"), h("p", {}, "old two")), under = () => h("div", { onClick: () => taps++ }, "tap ", h("b", {}, "me"));
    const same = { ...message("0").author, id: "6" };
    const ten = message("10", { content: "ten" }), eleven = message("11", { content: "" }), call = message("12", { type: 7, author: same });
    chat.open(p, "1", [ten, eleven, call]);
    addSlotRenderer("message-top:10", top);
    for (const id of ["10", "11", "12", "99"]) addSlotRenderer(`message:${id}`, under);
    await p.next();
    check("above and below", plain(chat.row("10").content), "old one\nold two\nten\n[tap ][*me*]");
    check("a message without text", plain(chat.row("11").content), "[tap ][*me*]");
    check("a line of Discord's stays", plain(chat.row("12").content), "ann joined");
    chat.tap("handleTapLink", { data: link(chat.row("11").content)[0].target });
    await p.settle();
    check("a tap", taps, 1);
    const edited = message("10", { content: "TEN" });
    chat.set([edited, eleven, call]);
    check("an edit, at once", plain(chat.row("10").content), "old one\nold two\nTEN\n[tap ][*me*]");
    chat.set([eleven, call]);
    check("deleted: the next one doesn't get what was on it", chat.list.map(r => plain(r.message?.content)), ["ann joined", "[tap ][*me*]", ""]);
    chat.go([message("20", { content: "x", channel_id: "3" })]);
    check("another channel", plain(chat.row("20").content), "x");
    p.discord = p.startDiscord(chat.files);
    chat.open(p, "1", [ten]);
    await p.next();
    check("Discord starts again", plain(chat.row("10").content), "old one\nold two\nten\n[tap ][*me*]");
    removeSlotRenderer("message:10", under);
    removeSlotRenderer("message-top:10", top);
    await p.next();
    check("gone", [plain(chat.row("10").content), chat.row("10").embeds], ["ten", undefined]);
}
{   // ---- what becomes of a tree ----
    const { blocks, around, embedOf } = await import("../host/react-native/lib/blocks.js");
    const t = (s, st) => ({ t: "text", s, st }), div = (c, st = {}, dir = "row", more) => ({ t: "div", dir, st, c, ...more }), img = (img, w, h = w, more) => ({ t: "div", dir: "col", st: { w, h }, c: [], img, ...more });
    const all = tree => { const b = blocks(tree, id => id); return { lines: b.lines.map(l => plain(l.nodes)), cards: b.cards.map(c => embedOf(c, "x", {})) }; };
    check("a distance is a space", all(div([t("a"), t("b")], { gap: 4 })).lines, ["a b"]);
    check("rows and columns", all(div([div([t("a"), t("b")]), div([t("c")], {}, "col"), t("d")], {}, "col")).lines, ["ab", "c", "d"]);
    check("nothing to say", all(div([t("  "), { t: "input", id: "x" }, div([])], {}, "col")), { lines: [], cards: [] });
    check("nothing at all", blocks(null), { lines: [], cards: [] });
    check("pictures of a plugin that aren't from the web are left out", all(div([img("data:image/png;base64,x", 100), img("file:///x", 100)], {}, "col")).cards, []);
    check("a picture on its own is an embed", all(img("https://x/y.png", 100, 50)).cards[0].image, { url: "https://x/y.png", proxyURL: "https://x/y.png", width: 100, height: 50 });
    check("a picture as a mark", all(t("")).cards.length + blocks({ t: "text", s: "", parts: ["a", { image: { url: "https://x", width: 99, height: 9 } }, { icon: { svg: "<svg/>" } }] }).cards.length, 1);
    const card = all(div([div([img("https://x/a", 16), t("place")]), div([img("https://x/b", 20), t("Ann", { weight: 600 })]), t("text", { size: 12 }), t("more")], { bg: 1 }, "col")).cards[0];
    check("a card", [card.author, card.footer, plain(card.description)], [{ name: "Ann", iconURL: "https://x/b" }, { text: "place", content: "place", iconURL: "https://x/a" }, "<subtext text>more"]);
    const bar = all(div([div([], { bg: 2, w: 4 }), div([t("a")], {}, "col")], { bg: 1 }));
    check("a coloured line isn't a card of its own", [bar.cards.length, plain(bar.cards[0].description)], [1, "a"]);
    const code = [{ type: "codeBlock", content: "x" }];
    check("after a block there is no empty line", [plain(around(code, [], blocks(t("a")).lines)), code.length], ["<codeBlock x>a", 1]);
    check("a text that Discord gives as text", plain(around("unsupported", blocks(t("a")).lines, [])), "a\nunsupported");
}
{   // ---- errors ----
    const { p, chat } = await start();
    const { addSlotRenderer } = p.shim("cinder/ui"), h = p.C.h;
    addSlotRenderer("message:10", () => { throw Error("broken"); });
    addSlotRenderer("message:11", () => h("div", {}, "fine"));
    chat.open(p, "1", [message("10"), message("11")]);
    await p.next();
    check("a plugin that breaks", [plain(chat.row("10").content), plain(chat.row("11").content)], ["hi", "hi\nfine"]);
    p.host.send;
    globalThis.__link.send(p.discord.session, "slot.message", "set", JSON.stringify(["11", { t: "div", dir: "row", c: 7 }]));
    await p.next();
    check("a tree that is none: Discord's own row", [plain(chat.row("11").content), p.reports.includes("row")], ["hi", true]);
}
{   // ---- a Discord that is different ----
    const wrong = async (path, make) => {
        const chat = makeChat({ without: [path], files: { [path]: make } });
        const p = await startPhone({ plugins: ["messageLinkEmbeds"], system: others(), discord: chat.files });
        for (const f of [path, `${R}MessageWithContent.tsx`, `${N}hooks/useRelativeTimestampUpdates.tsx`, `${N}MessagesHandlers.tsx`, `${R}resolveMessageContentColors.tsx`]) p.discord.r(f);
        await p.settle();
        return [p.state("slot.message"), p.state("text.messageHeader")];
    };
    check("no colours: only this is missing", await wrong(`${R}resolveMessageContentColors.tsx`, () => ({ default: 5 })), ["missing", "yes"]);
    check("other handlers", await wrong(`${N}MessagesHandlers.tsx`, () => ({ MessagesHandlers: class { } })), ["missing", "yes"]);
}
done();
