// MessageLogger's normal file on a phone (runtime/host/react-native/hook.deletedLook.js): what stays in a chat and how
// it looks, what it lets go of, and that no message text reaches the plugins. Discord's dispatcher and its list of
// messages are written anew after 359.0, as deep as Cinder looks; the rows are those of phone_chat.mjs.
import { startPhone } from "./phone.mjs";
import { makeChat, message as record } from "./phone_chat.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const LISTS = "lib/ChannelMessages.tsx", STORE = "stores/MessageStore.tsx", DISPATCHER = "Dispatcher.tsx";
const SECRET = "pssst", ANN = { id: "5", username: "ann", globalName: "Ann", bot: false }, ME = { id: "6", username: "me", globalName: "Me", bot: false }, BOT = { id: "7", username: "bot", globalName: "Bot", bot: true };
const m = (id, content = `${SECRET} ${id}`, more) => record(String(id), { author: ANN, content, ...more });
const RED = 0xffda3e44, BEHIND = 0x1ada3e44;

function makeStore() {
    const x = { saved: [], changes: 0, channels: { 1: { id: "1", guild_id: "2", parent_id: "3" }, 8: { id: "8", guild_id: "2" } } };
    class Cache { constructor(l = []) { this.l = l; } has(id) { return this.l.some(r => r.id === id); } }
    class ChannelMessages {
        static _channelMessages = {};
        static get(id) { return ChannelMessages._channelMessages[id]; }
        static getOrCreate(id) { return ChannelMessages._channelMessages[id] ??= new ChannelMessages(id); }
        static clear(id) { delete ChannelMessages._channelMessages[id]; }
        static commit(l) { ChannelMessages._channelMessages[l.channelId] = l; }
        constructor(channelId) { Object.assign(this, { channelId, ready: false, hasFetched: false, hasMoreBefore: true, hasMoreAfter: false, _array: [], _map: {}, _before: new Cache(), _after: new Cache() }); }
        mutate(more) { return Object.assign(new ChannelMessages(this.channelId), this, more); }
        with(l) { return this.mutate({ _array: l, _map: Object.fromEntries(l.map(r => [r.id, r])) }); }
        get length() { return this._array.length; }
        get(id) { return this._map[id]; }
        has(id) { return !!this._map[id] || this._before.has(id) || this._after.has(id); }
        first() { return this._array[0]; }
        last() { return this._array.at(-1); }
        remove(id) { return this.with(this._array.filter(r => r.id !== id)); }
        removeMany(ids) { return ids.some(id => this.has(id)) ? this.with(this._array.filter(r => !ids.includes(r.id))) : this; }
        update(id, f) { return this.with(this._array.map(r => r.id === id ? f(r) : r)); }
        insertInOrder(r) {
            if (!this._map[r.id] && this.hasFetched && this.hasMoreBefore && this._array.length && +r.id < +this._array[0].id) return this;
            return this.with([...this._array.filter(o => o.id !== r.id), r].sort((a, b) => a.id - b.id));
        }
        loadComplete({ messages, before = false, hasMoreBefore = true, hasMoreAfter = false }) {
            return this.with(before ? [...messages, ...this._array] : messages).mutate({ ready: true, hasFetched: true, hasMoreBefore, hasMoreAfter: before ? this.hasMoreAfter : hasMoreAfter });
        }
    }
    const handlers = {
        CONNECTION_OPEN() { for (const l of Object.values(ChannelMessages._channelMessages)) ChannelMessages.commit(l.mutate({ ready: false })); },
        LOAD_MESSAGES_SUCCESS(a) { ChannelMessages.commit(ChannelMessages.getOrCreate(a.channelId).loadComplete(a)); },
        MESSAGE_CREATE(a) { const l = ChannelMessages.getOrCreate(a.message.channel_id); if (!l.ready) return false; ChannelMessages.commit(l.insertInOrder(a.message)); },
        MESSAGE_UPDATE({ message: d }) {
            const l = ChannelMessages.getOrCreate(d.channel_id);
            if (!l.has(d.id)) return false;
            ChannelMessages.commit(l.update(d.id, own => ({ ...own, ...d.content === undefined ? null : { content: d.content }, ...d.edited_timestamp ? { editedTimestamp: new Date(d.edited_timestamp) } : null, ...d.embeds ? { embeds: d.embeds } : null })));
        },
        MESSAGE_DELETE(a) { const l = ChannelMessages.getOrCreate(a.channelId); if (!l.has(a.id)) return false; ChannelMessages.commit(l.remove(a.id)); },
        MESSAGE_DELETE_BULK(a) { const l = ChannelMessages.getOrCreate(a.channelId), now = l.removeMany(a.ids); if (now === l) return false; ChannelMessages.commit(now); },
        CHANNEL_DELETE(a) { ChannelMessages.clear(a.channel.id); },
        LOGOUT() { for (const id of Object.keys(ChannelMessages._channelMessages)) ChannelMessages.clear(id); },
    };
    const queue = [];
    let busy = false;
    const dispatcher = {
        _interceptors: [],
        addInterceptor(f) { this._interceptors.push(f); },
        dispatch(a) {
            queue.push(a);
            if (busy) return;
            busy = true;
            try {
                while (queue.length) {
                    const action = queue.shift();
                    if (this._interceptors.some(f => f(action))) continue;
                    x.saved.push(action.type);   // the parts that save messages, count what is unread and so on
                    if (handlers[action.type]?.(action) !== false) store.emitChange();
                }
            } finally { busy = false; }
        },
    };
    const store = Object.create({ emitChange() { x.changes++; x.draw?.(); } });
    x.files = {
        [DISPATCHER]: () => ({ default: dispatcher }), [LISTS]: () => ({ default: ChannelMessages }), [STORE]: () => ({ default: store }),
        "stores/ChannelStore.tsx": () => ({ default: { getChannel: id => x.channels[id] } }), "stores/UserStore.tsx": () => ({ default: { getCurrentUser: () => ME } }),
    };
    return Object.assign(x, { dispatcher, ChannelMessages });
}

async function start({ settings, files, plugins = ["messageLogger"], messages = [m(10), m(20), m(30)] } = {}) {
    const x = makeStore(), d = makeDiscord();
    const chat = makeChat({ files: { ...d.files, ...x.files, ...files } });
    const p = await startPhone({ plugins, settings: { MessageLogger: settings ?? {} }, system: others(), discord: chat.files });
    x.asks = [];
    const from = p.host.from;
    p.host.from = (...a) => { x.asks.push(a.map(String).join(" ")); return from(...a); };
    p.next = async () => { for (let i = 0; i < 3; i++) { p.tick(60); await p.settle(); p.discord.fire(30); } };
    p.set = async (key, value) => { globalThis.__link.native.settingSet("MessageLogger", key, JSON.stringify(value)); p.host.from(0, "settings.component", "changed", JSON.stringify(["MessageLogger", key])); await p.next(); };
    const list = (channel = "1") => x.ChannelMessages.get(channel)?._array ?? [];
    x.act = async (type, more) => { x.dispatcher.dispatch({ type, ...more }); await p.next(); };
    x.load = (messages, more) => x.act("LOAD_MESSAGES_SUCCESS", { channelId: "1", messages, ...more });
    x.remove = (id, more) => x.act("MESSAGE_DELETE", { id: String(id), channelId: "1", ...more });
    x.edit = (id, content, at = "2026-01-02T00:00:00.000Z", more) => x.act("MESSAGE_UPDATE", { message: { id: String(id), channel_id: "1", content, edited_timestamp: at, ...more } });
    x.ids = channel => list(channel).map(r => r.id);
    chat.open(p, "1", []);
    x.draw = () => chat.set(list());
    await x.load(messages);
    x.helper = (name, ...args) => p.C.runAs("MessageLogger", () => globalThis.VencordNative.pluginHelpers.MessageLogger[name](...args));
    x.sheet = async id => {
        d.full = true;
        p.discord.r("modules/action_sheet/native/ActionSheetActionCreators.tsx").default.openLazy(Promise.resolve({ default: p.discord.r("modules/messages/native/long_press/LongPressMessageActionSheet.tsx").default }), "m", { message: list().find(r => r.id === String(id)), channel: x.channels[1] });
        await p.next();
        return d.sheets.at(-1).root;
    };
    return { p, x, d, chat };
}
const look = (chat, id) => { const r = chat.list.find(e => e.message?.id === String(id)); return [r?.message.textColor, r?.backgroundHighlight]; };
const words = n => Array.isArray(n) ? n.map(words).join("") : typeof n === "string" ? n : n?.content === undefined ? "" : words(n.content);
const PLAIN = ["dark textColor", undefined], MARKED = [RED, { backgroundColor: BEHIND, gutterColor: RED }];
const bad = p => [p.failed, p.reports.filter(r => !["running", "messages"].includes(r)), p.log.filter(l => l.startsWith("error"))];

{   // ---- deleted ----
    const { p, x, chat } = await start();
    check("it runs, with the features it needs", [p.status("MessageLogger").state, p.status("MessageLogger").started, p.state("hook.deletedLook")], ["yes", true, "yes"]);
    check("as Discord draws it", look(chat, 20), PLAIN);
    await x.remove(20);
    check("a deleted message stays, in its place", x.ids(), ["10", "20", "30"]);
    check("in red, and only that one", [look(chat, 20), look(chat, 10), look(chat, 30)], [MARKED, PLAIN, PLAIN]);
    check("VoiceOver says so", chat.row("20").timestampAccessibilityLabel.endsWith(", deleted"), true);
    check("the rest of Discord heard of it", x.saved.at(-1), "MESSAGE_DELETE");
    await x.remove(20);
    check("told twice (the request, then the gateway): still once", x.ids(), ["10", "20", "30"]);
    await x.act("MESSAGE_CREATE", { message: m(40) });
    check("a new message", [x.ids(), look(chat, 40)], [["10", "20", "30", "40"], PLAIN]);
    await x.act("MESSAGE_DELETE_BULK", { channelId: "1", ids: ["10", "40", "999"] });
    check("many at once", [x.ids(), look(chat, 10), look(chat, 40), look(chat, 30)], [["10", "20", "30", "40"], MARKED, MARKED, PLAIN]);

    // Discord loads the chat again after it was away. The server doesn't have the deleted ones any more.
    await x.act("CONNECTION_OPEN");
    await x.load([m(30), m(50)]);
    check("a chat that is loaded again has them, as far as it is loaded", [x.ids(), look(chat, 40)], [["30", "40", "50"], MARKED]);
    await x.load([m(5), m(15)], { before: true, hasMoreBefore: false });
    check("the others come with their part", x.ids(), ["5", "10", "15", "20", "30", "40", "50"]);
    await x.load([m(12), m(15)], { hasMoreAfter: true });
    check("a part in the past: nothing from after it", x.ids(), ["12", "15"]);
    check("nothing failed", bad(p), [[], [], []]);
    check("no text left Discord's side", [x.asks.some(a => a.includes(SECRET)), p.log.some(l => l.includes(SECRET))], [false, false]);
}
{   // ---- what isn't a deletion, and what is ignored ----
    const { x, chat } = await start({ messages: [m(10), m(11, "own", { author: ME }), m(12, "beep", { author: BOT }), m(13, "only you", { flags: 64 }), m(14, "failed", { state: "SEND_FAILED" })] });
    await x.remove(10, { local: true });
    check("dismissed on this device", x.ids().includes("10"), false);
    for (const id of [11, 12, 13, 14]) await x.remove(id);
    check("yours stays; bots, \"only you can see this\" and one never sent don't", [x.ids(), look(chat, 11)], [["11"], MARKED]);
    const without = async settings => { const { x } = await start({ settings }); await x.remove(20); return x.ids().includes("20"); };
    check("the lists of people, channels, categories and servers to ignore", [await without({ ignoreUsers: "9, 5" }), await without({ ignoreChannels: "1" }), await without({ ignoreChannels: "3" }), await without({ ignoreGuilds: "2\n" }), await without({ ignoreUsers: "55" })], [false, false, false, false, true]);
    check("switched off for deletions", await without({ logDeletes: false }), false);
    const own = await start({ settings: { ignoreSelf: true, ignoreBots: false }, messages: [m(11, "own", { author: ME }), m(12, "beep", { author: BOT })] });
    await own.x.remove(11); await own.x.remove(12);
    check("yours ignored, bots not", own.x.ids(), ["12"]);
}
{   // ---- edited ----
    const { p, x, d, chat } = await start();
    await x.edit(20, "second");
    await x.edit(20, "third", "2026-01-03T00:00:00.000Z");
    const content = () => chat.row("20").content;
    check("the old versions above it, small, oldest first, each with (edited)", [content().filter(n => n.type === "subtext").map(words), words(content().at(-1))], [[`${SECRET} 20 (edited)`, "second (edited)"], "third"]);
    check("it isn't red", look(chat, 20), PLAIN);
    check("Discord's own text is untouched, so editing or copying it never has the history", x.ChannelMessages.get("1").get("20").content, "third");
    await x.edit(20, "third", "2026-01-04T00:00:00.000Z");
    await x.edit(20, undefined, undefined, { embeds: [{ type: "link", url: "https://x" }] });
    await x.act("MESSAGE_UPDATE", { message: { id: "20", channel_id: "1", content: "fourth" } });
    await x.act("MESSAGE_UPDATE", { message: { id: "20", channel_id: "1", content: "third" } });
    check("a preview, the same text or one that Discord doesn't call edited isn't an edit", content().filter(n => n.type === "subtext").length, 2);
    check("no text has left", x.asks.some(a => a.includes(SECRET)), false);

    const link = content()[0].content.find(n => n.type === "link");
    chat.tap("handleTapLink", { data: link.target });
    await p.next();
    ok("a tap on (edited) opens the history", d.sheets.length === 1 && d.sheets[0].root.text().includes("third"), d.sheets.map(s => s.root.text()));
    check("with this one message and nothing else", x.asks.filter(a => a.includes(SECRET)).length, 1);
    chat.tap("handleTapLink", { data: { action: "other" } });
    const own = p.C.plugins.find(q => q.name === "MessageLogger"), { openHistory } = own;
    own.openHistory = (_, entry) => { throw Error(entry.content + entry.edits[0].content); };
    chat.tap("handleTapLink", { data: link.target });
    await p.next();
    check("an error there: only its kind is logged", p.log.splice(0).filter(l => l.startsWith("error")), ["error [host] hook.deletedLook: history: Error"]);
    own.openHistory = openHistory;
    chat.log.length = 0;
    chat.tap("handleTapLink", { data: { action: "other" } });
    check("other links are Discord's", chat.log, [["link", { action: "other" }]]);

    await p.set("inlineEdits", false);
    check("not shown in the chat", [content().length, words(content())], [1, "third"]);
    await p.set("inlineEdits", true);
    check("and again", content().filter(n => n.type === "subtext").length, 2);
    await x.remove(20);
    check("edited, then deleted", [look(chat, 20), content().filter(n => n.type === "subtext").length], [MARKED, 2]);
    await p.set("logEdits", false);
    await x.edit(30, "new");
    check("edits not wanted", words(chat.row("30").content), "new");
    await x.load([m(10)]);
    check("a deleted one is put back, whatever else was done to it", x.ids(), ["10", "20"]);
    await p.set("logEdits", true);
    await x.edit(10, "x");
    await x.load([m(30)], { hasMoreBefore: false });
    check("an edited one isn't put back", x.ids(), ["20", "30"]);
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- a message that mentions you has a colour of Discord's ----
    const { x, chat } = await start({ messages: [m(10, "a", { mentioned: true }), m(20, "b", { mentioned: true })] });
    const own = ["dark textColor", { backgroundColor: 1, gutterColor: 2 }];
    await x.edit(10, "new");
    await x.remove(20);
    check("edited: it stays; deleted: red", [look(chat, 10), look(chat, 20)], [own, MARKED]);
    await x.helper("toggleHighlight", "20");
    for (let i = 0; i < 2; i++) await x.act("MESSAGE_CREATE", { message: m(30 + i) });
    check("without the red it is there again", look(chat, 20), own);
}
{   // ---- an old version with more than words in a line ----
    const { x, chat } = await start({ messages: [m(20, "```code```"), m(30, "words")] });
    await x.edit(20, "now");
    await x.edit(30, "now");
    check("a block stays as it is, with a line of its own for (edited)", chat.row("20").content.map(n => [n.type, words(n)]), [["codeBlock", "code"], ["subtext", "(edited)"], ["text", "now"]]);
    check("words are small", chat.row("30").content.map(n => n.type), ["subtext", "text"]);
}
{   // ---- the menus ----
    const { p, x, d, chat } = await start();
    const labels = async id => { const root = await x.sheet(id), l = d.labels(root).flat(); return [l, root]; };
    let [all, root] = await labels(20);
    check("nothing for a message like any other", all.filter(l => /Highlight|History/.test(l)), []);
    await x.remove(20);
    [all, root] = await labels(20);
    ok("a deleted one: both entries", ["Toggle Deleted Highlight", "Clear Message History"].every(l => all.includes(l)), all);
    check("and nothing that needs the message to be there", all.filter(l => /^(Reply|Forward|Edit Message|Delete Message|Pin Message)$/.test(l)), []);
    d.press(root, "Toggle Deleted Highlight");
    await p.next();
    check("the red goes, the message stays, VoiceOver still says it", [look(chat, 20), x.ids(), /deleted/.test(chat.row("20").timestampAccessibilityLabel)], [PLAIN, ["10", "20", "30"], true]);
    await x.helper("toggleHighlight", "20"); await p.next();
    check("and back", look(chat, 20), MARKED);
    await x.edit(30, "new");
    [all, root] = await labels(30);
    check("an edited one", all.filter(l => /Highlight|History/.test(l)), ["Clear Message History"]);
    ok("which can still be answered", all.includes("Reply"));
    check("the ids of the channel, for its menu", [x.helper("historyIds", "1"), x.helper("historyIds", "8")], [["20", "30"], []]);
    d.press(root, "Clear Message History");
    await p.next();
    check("cleared: only the new text", words(chat.row("30").content), "new");
    [all, root] = await labels(20);
    d.press(root, "Clear Message History");
    await p.next();
    check("a deleted one leaves the chat", [x.ids(), x.helper("historyIds", "1")], [["10", "30"], []]);
    await x.load([m(10), m(30)]);
    check("for good", x.ids(), ["10", "30"]);
}
{   // ---- letting go ----
    const { p, x, chat } = await start();
    await x.remove(10); await x.edit(30, "new");
    p.setPlugin("MessageLogger", false);
    await p.next();
    check("switched off: the deleted one goes, the edited one has only its text", [x.ids(), words(chat.row("30").content)], [["20", "30"], "new"]);
    await x.remove(20);
    check("and Discord is as always", x.ids(), ["30"]);
    p.setPlugin("MessageLogger", true);
    await p.next();
    check("on again: nothing is left from before", [x.ids(), x.helper("historyIds", "1"), words(chat.row("30").content)], [["30"], [], "new"]);
    await x.remove(30);
    check("and it works", x.ids(), ["30"]);
    await x.act("LOGOUT");
    await x.load([m(29), m(31)]);
    check("another account sees none of it", [x.ids(), x.helper("historyIds", "1")], [["29", "31"], []]);
    await x.remove(29);
    await x.act("CHANNEL_DELETE", { channel: { id: "1" } });
    check("a channel that is gone", x.helper("historyIds", "1"), []);
}
{   // ---- limits ----
    const many = Array.from({ length: 520 }, (_, i) => m(1000 + i));
    const { x, p } = await start({ messages: many });
    await x.act("MESSAGE_DELETE_BULK", { channelId: "1", ids: many.map(r => r.id) });
    check("500 messages, the oldest go", [x.ids().length, x.ids()[0], x.helper("historyIds", "1").length], [500, "1020", 500]);
    const big = await start({ messages: [m(1, "a".repeat(400000)), m(2, "b".repeat(400000)), m(3, "c".repeat(400000)), m(4)] });
    for (const id of [1, 2, 3]) await big.x.remove(id);
    check("a million characters", big.x.ids(), ["2", "3", "4"]);
    for (let i = 0; i < 30; i++) await big.x.edit(4, `v${i}`, `2026-01-02T00:00:${10 + i}.000Z`);
    check("20 old versions of one", big.chat.row("4").content.filter(n => n.type === "subtext").length, 20);
    check("nothing failed", [bad(p), bad(big.p)], [[[], [], []], [[], [], []]]);
}
{   // ---- another Discord, and an error ----
    const state = async files => { const s = await start({ files }); await s.x.remove(20); return [s.p.state("hook.deletedLook"), s.p.status("MessageLogger").started, s.x.ids().includes("20")]; };
    const bare = makeStore();
    delete bare.dispatcher.addInterceptor;
    check("no interceptors: Discord's way", await state(bare.files), ["missing", false, false]);
    const x = makeStore();
    delete x.ChannelMessages.prototype.insertInOrder;
    check("another list", await state(x.files), ["missing", false, false]);
    const { p, x: y, chat } = await start();
    await y.remove(20);
    y.ChannelMessages.prototype.insertInOrder = () => { throw Error("Discord's own"); };
    await y.load([m(10), m(30)]);
    check("an error: Discord's list, and only a fixed word about it", [y.ids(), chat.list.filter(r => r.message).length, bad(p)[1][0]], [["10", "30"], 2, "message-log"]);
}
{   // ---- the settings ----
    const { p } = await start();
    const def = p.C.plugins.find(q => q.name === "MessageLogger").settings.def;
    check("no log file and no fallback on a phone", [def.logToFile.hidden, def.editsInContent.hidden, !!def.logDeletes.hidden], [true, true, false]);
    ok("its page says what is different", /Everything is forgotten/.test(p.status("MessageLogger").notes.join(" ")));
    const own = p.C.plugins.find(q => q.name === "MessageLogger");
    check("it asks for no requests, no messages and no place in the rows", [own.httpRequest, own.httpResponse, own.gateway, p.shim("@api/MessageAccessories").accessories.size], [undefined, undefined, undefined, 0]);
}
done();
