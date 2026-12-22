// message.look on a phone: messages that plugins draw differently, with their normal files. Only what is drawn
// changes: Discord's own message is compared after every step. SEEDS=100 for more rounds of the random test.
import { startPhone } from "./phone.mjs";
import { makeChat, message as made, N, R } from "./phone_chat.mjs";
import { makeDiscord } from "./phone_discord.mjs";
import { api } from "./phone_http.mjs";
import { click, others } from "./phone_messages.mjs";
import { looked, lookFrom, leftOut, together } from "../host/looks.mjs";
import { check, done, ok } from "./harness.mjs";

const id = n => `4000000000000000${String(n).padStart(2, "0")}`;
const CHANNELS = {
    1: { id: "1", guild_id: "2", type: 0, nsfw: true }, 3: { id: "3", guild_id: "2", type: 0, nsfw_: false }, 4: { id: "4", guild_id: "2", type: 11, parent_id: "1", nsfw: false },
    5: { id: "5", type: 1 }, 6: { id: "6", guild_id: "2", type: 0 }, 7: { id: "7", guild_id: "2", type: 11, parent_id: "3" }, 8: { id: "8", guild_id: "2", type: 0, isNSFW: () => true },
};
const GATEWAY = "modules/gateway/GatewaySocketDispatcher.tsx", USERS = "stores/UserStore.tsx", REPLIES = "modules/replies/ReferencedMessageStore.tsx";
const file = (n, more) => ({ id: `7${n}`, filename: `f${n}.png`, url: `https://cdn/${n}.png`, proxy_url: `https://media/${n}.png`, description: `what is on ${n}`, flags: 0, width: 4, height: 3, ...more });
const VIDEO = "https://youtu.be/abcdefghijk";
const video = more => ({ type: "video", url: VIDEO, title: "SHOCKING", provider: { name: "YouTube" }, video: { url: "https://www.youtube.com/embed/abcdefghijk" }, thumbnail: { url: "https://i.ytimg.com/x.jpg", proxy_url: "https://media/x.jpg", width: 4, height: 3 }, ...more });
// As the gateway sends it, and Discord's record of it. Everything in a record is frozen: Cinder must never change it.
const raw = (n, more) => ({
    id: id(n), channel_id: "1", guild_id: "2", type: 0, content: `m${n}`, author: { id: "500000000000000001", username: "ann" }, timestamp: "2026-12-01T10:00:00.000Z",
    attachments: [], embeds: [], components: [], mentions: [], ...more,
});
const freeze = v => { if (v && typeof v === "object" && !Object.isFrozen(v) && !(v instanceof Date)) { Object.freeze(v); Object.values(v).forEach(freeze); } return v; };
class Snapshot { constructor(m) { this.message = m; } }
const embedOf = e => ({ id: `embed_${e.url}`, type: e.type, url: e.url, rawTitle: e.title, ...(e.thumbnail && { thumbnail: { url: e.thumbnail.url, proxyURL: e.thumbnail.proxy_url, width: 4, height: 3 } }) });
const parts = m => ({ content: m.content, attachments: structuredClone(m.attachments ?? []), embeds: (m.embeds ?? []).map(embedOf), stickerItems: structuredClone(m.sticker_items ?? []), components: structuredClone(m.components ?? []) });
const record = m => freeze(made(m.id, {
    ...parts(m), channel_id: m.channel_id, type: m.type, author: m.author, mentions: (m.mentions ?? []).map(u => u.id), messageReference: structuredClone(m.message_reference),
    messageSnapshots: (m.message_snapshots ?? []).map(s => new Snapshot(parts(s.message))),
}));

function discord() {
    const people = new Map(), replies = new Map(), State = { LOADED: 0, NOT_LOADED: 1, DELETED: 2 };
    class User { constructor(u) { this.id = u.id; this.username = u.username; } }
    class UserStore { getUser(i) { return people.get(i); } getCurrentUser() { return { id: "500000000000000009" }; } }
    class Replies { getMessageByReference(r) { return replies.get(r?.message_id) ?? { state: State.NOT_LOADED }; } }
    const users = new UserStore(), answers = new Replies();
    const chat = makeChat({ files: {
        "stores/ChannelStore.tsx": () => ({ default: { getChannel: i => CHANNELS[i] } }), [USERS]: () => ({ default: users }), "records/UserRecord.tsx": () => ({ default: User }),
        "modules/messages/MessageRecordUtils.tsx": () => ({ createMessageRecord: record }), [REPLIES]: () => ({ default: answers, ReferencedMessageState: State }),
        [GATEWAY]: () => ({ default: class { receiveDispatch() { } } }),
    } });
    // The row asks Discord's stores for names, and for the message that is answered, while it is made.
    const row = `${R}MessageWithContent.tsx`, [make, ...rest] = chat.files[row];
    chat.files[row] = [r => {
        const own = make(r);
        return { ...own, generateMessageRowData(item, options, theme) {
            if (chat.broken) throw Error("Discord's own");
            const out = own.generateMessageRowData(item, options, theme), m = item.message;
            chat.made.push(m);
            if (/<@\d+>/.test(m.content)) out.message.content = [{ type: "text", content: m.content.replace(/<@(\d+)>/g, (_, i) => `@${users.getUser(i)?.username ?? "unknown-user"}`) }];
            if (m.messageReference) {
                const a = answers.getMessageByReference(m.messageReference);
                out.message.referencedMessage = a.state === State.LOADED ? { state: 0, message: { id: a.message.id, username: a.message.author.username, content: a.message.content } } : { state: a.state };
            }
            return out;
        } };
    }, ...rest];
    return Object.assign(chat, { made: [], people, replies, users, answers });
}
const start = async (options = {}, chat = discord()) => {
    const server = options.server ?? api();
    const p = await startPhone({ ...options, system: { ...others("gateway", "http", "rest", "message.look", "slot.message"), ...options.system }, discord: { ...options.discord, ...chat.files, ...server.modules } });
    const D = p.discord.r(GATEWAY).default;
    p.rest = async () => { for (let i = 0; i < 6; i++) await p.settle(); };
    // Some time passes, for what waits to update rows.
    p.draw = async () => { await p.rest(); p.discord.fire(30); await p.rest(); };
    p.chat = chat;
    p.channel = async messages => {
        for (const m of messages) new D().receiveDispatch(m, "MESSAGE_CREATE");
        const records = messages.map(record);
        chat.open(p, "1", records);
        await p.draw();
        return records;
    };
    return p;
};
const looks = (p, plugin) => p.shim("@api/MessageLooks").messageLooks(plugin);
// What somebody sees and hears of a message.
const seen = (p, n) => { const r = p.chat.row(id(n)); return r && [(r.files ?? []).map(f => (f.spoiler ? "spoiler: " : "") + f.says), (r.embeds ?? []).map(e => e.title ?? e.url), r.stickers ?? [], r.buttons ?? 0]; };
const words = (p, n) => JSON.stringify(p.chat.row(id(n)).content ?? "");
const fine = p => [p.failed, p.log.filter(l => l.startsWith("error")), p.reports.filter(w => ["row", "look", "chat"].includes(w))];
const HIDDEN = "spoiler: Hidden picture", NONE = [[], [], [], 0];
const FULL = { attachments: [file(1), file(2)], embeds: [video()], sticker_items: [{ id: "8", name: "wave", format_type: 1 }], components: [{ type: 1 }] };
const ALL = [["what is on 1", "what is on 2"], ["SHOCKING"], ["wave"], 1], BLURRED = [[HIDDEN, HIDDEN], ["SHOCKING"], ["wave"], 1];

{   // ---- BlurNSFW ----
    const p = await start({ plugins: ["blurNsfw"], settings: { BlurNSFW: { ignoredChannels: "8" } } }), { chat } = p;
    const own = await p.channel([raw(1, FULL), raw(2, { channel_id: "3", ...FULL }), raw(3, { channel_id: "4", attachments: [file(3)] }), raw(4, { channel_id: "5", attachments: [file(4)] }),
        raw(5, { channel_id: "6", attachments: [file(5)] }), raw(6, { channel_id: "7", attachments: [file(6)] }), raw(7, { channel_id: "8", attachments: [file(7)] }),
        raw(8, { attachments: [file(8, { flags: 8 }), file(9, { filename: "SPOILER_x.png" })] }), raw(9, { message_snapshots: [{ message: { content: "", attachments: [file(10)] } }] }), raw(10, { channel_id: "99", attachments: [file(11)] })]);
    check("ready, and it runs", [p.state("message.look"), p.status("BlurNSFW").started, fine(p)], ["yes", true, [[], [], []]]);
    check("an NSFW channel: its pictures are spoilers that say nothing, everything else stays", seen(p, 1), BLURRED);
    check("another channel", seen(p, 2), ALL);
    check("a thread is as its channel", [seen(p, 3)[0], seen(p, 6)[0]], [[HIDDEN], ["what is on 6"]]);
    check("a private chat has no such mark", seen(p, 4)[0], ["what is on 4"]);
    check("a channel that doesn't say: in doubt blurred", seen(p, 5)[0], [HIDDEN]);
    check("a channel Discord doesn't know, too", seen(p, 10)[0], [HIDDEN]);
    check("a channel the user left out", seen(p, 7)[0], ["what is on 7"]);
    check("a spoiler of the sender's stays as it is", seen(p, 8)[0], ["spoiler: what is on 8", "spoiler: what is on 9"]);
    check("a forwarded picture", chat.row(id(9)).forwarded, [{ files: [{ url: "https://cdn/10.png", spoiler: true, says: "Hidden picture" }] }]);
    ok("Discord's own messages are the very same", chat.screen().messages.every((m, i) => m === own[i]));
    p.setPlugin("BlurNSFW", false);
    await p.draw();
    check("off: everything is as Discord has it, at once", [seen(p, 1), seen(p, 3)[0], seen(p, 5)[0], chat.row(id(9)).forwarded[0].files[0].says], [ALL, ["what is on 3"], ["what is on 5"], "what is on 10"]);
    p.setPlugin("BlurNSFW", true);
    await p.draw();
    check("on again", seen(p, 1), BLURRED);
    p.C.plugins.find(x => x.name === "BlurNSFW").settings.store.blurAmount = 0;
    await p.draw();
    check("a blur of 0 is none", seen(p, 1), ALL);
    check("nothing went wrong", fine(p), [[], [], []]);
}
{   // ---- HideMedia ----
    const p = await start({ plugins: ["hideMedia"] }), { chat } = p, m = raw(1, FULL), forwarded = raw(3, { message_snapshots: [{ message: { content: "f", ...FULL } }] });
    const own = await p.channel([m, raw(2, FULL), forwarded]);
    check("nothing is hidden, and nothing is held back", [seen(p, 1), seen(p, 2)], [ALL, ALL]);
    ok("the entry", click(p, "HideMedia", "vc-hide-media", m) && click(p, "HideMedia", "vc-hide-media", forwarded));
    await p.draw();
    check("hidden, only these messages", [seen(p, 1), seen(p, 2), chat.row(id(3)).forwarded], [NONE, ALL, [{}]]);
    ok("the text stays", words(p, 1).includes("m1"));
    // An edit, or a preview that comes late, is another record of the same message.
    chat.set([record({ ...m, content: "edited", embeds: [video(), video({ url: "https://two" })] }), own[1], own[2]]);
    await p.draw();
    check("an edit doesn't bring anything back", [seen(p, 1), words(p, 1).includes("edited")], [NONE, true]);
    chat.set(own);
    p.setPlugin("HideMedia", false);
    await p.draw();
    check("off: at once", seen(p, 1), ALL);
    p.setPlugin("HideMedia", true);
    await p.draw();
    check("on again: hidden again, it was saved", seen(p, 1), NONE);
    ok("Show Media", click(p, "HideMedia", "vc-hide-media", m));
    await p.draw();
    check("shown", [seen(p, 1), chat.screen().messages[0] === own[0]], [ALL, true]);
    check("nothing went wrong", fine(p), [[], [], []]);
}
{   // ---- held back: the plugin is on, and nothing comes from the runtime ----
    for (const [what, options] of [["the runtime doesn't answer", { bridge: { receive() { } } }], ["the plugin is off after a crash", null]]) for (const [name, folder] of [["BlurNSFW", "blurNsfw"], ["HideMedia", "hideMedia"]]) {
        const p = await start({ plugins: [folder], ...(options ?? { crashed: [name] }) }), { chat } = p, all = name === "HideMedia";
        await p.channel([raw(1, FULL), raw(2, { channel_id: "3", ...FULL }), raw(3, { channel_id: "3", attachments: [file(3)] })]);
        const held = all ? [[HIDDEN, HIDDEN], [], [], 0] : BLURRED;
        check(`${name}, ${what}: held back`, [seen(p, 1), seen(p, 2), seen(p, 3)[0]], [held, all ? held : ALL, all ? [HIDDEN] : ["what is on 3"]]);
        for (let i = 0; i < 5; i++) { p.discord.fire(2000); await p.draw(); }
        check("for as long as it takes", seen(p, 1), held);
        check("a link where something is left out, and only there", [words(p, 1).includes("Hidden until Cinder answers"), words(p, 3).includes("Hidden until")], [all, false]);
        if (all) {
            const target = /"target":(\{[^}]*\})/.exec(words(p, 1))[1];
            chat.tap("handleTapLink", { messageId: id(1), data: JSON.parse(target) });
            await p.draw();
            check("one tap shows it, without the runtime, and only this one", [seen(p, 1), words(p, 1).includes("Hidden until"), seen(p, 2)], [ALL, false, held]);
            chat.tap("handleTapLink", { messageId: id(1), data: "https://a" });
            check("another link is Discord's", chat.log.splice(0), [["link", "https://a"]]);
        }
        p.setPlugin(name, false);
        p.discord.fire(2000);
        await p.draw();
        check("the user's way out: switched off", [seen(p, 1), seen(p, 2)], [ALL, ALL]);
    }
}
{   // ---- the runtime has said what is hidden, and then it dies ----
    const p = await start({ plugins: ["hideMedia", "blurNsfw"] }), { chat } = p, m = raw(1, FULL), wait = () => { const end = Date.now() + 520; while (Date.now() < end); };
    const own = await p.channel([m, raw(2, FULL)]);
    click(p, "HideMedia", "vc-hide-media", m);
    await p.draw();
    globalThis.__link.send = () => false;
    chat.set([...own, record(raw(3, FULL))]);
    check("what it said still counts, also for a new message", [seen(p, 1), seen(p, 3)], [NONE, BLURRED]);
    p.setPlugin("HideMedia", false);
    p.setPlugin("BlurNSFW", false);
    wait();
    chat.set([...own]);
    await p.draw();
    check("and the user's switch, without it", [seen(p, 1), seen(p, 2)], [ALL, ALL]);
}
{   // ---- both: one shows, the other still hides ----
    const p = await start({ plugins: ["blurNsfw", "hideMedia"] }), m = raw(1, FULL);
    await p.channel([m]);
    click(p, "HideMedia", "vc-hide-media", m);
    await p.draw();
    check("hidden wins", seen(p, 1), NONE);
    p.setPlugin("HideMedia", false);
    await p.draw();
    check("still blurred", seen(p, 1), BLURRED);
    p.setPlugin("BlurNSFW", false);
    await p.draw();
    check("and as Discord has it", seen(p, 1), ALL);
}
{   // ---- what a plugin says while it is off, or after its start failed ----
    const p = await start({ plugins: ["hideMedia"] });
    await p.channel([raw(1, FULL)]);
    p.setPlugin("HideMedia", false);
    await p.draw();
    check("off: not taken", [looks(p, "HideMedia").set(id(1), { hide: true }), looks(p, "Nobody").all([[id(1), { hide: true }]])], [false, false]);
    await p.draw();
    check("nothing changes", seen(p, 1), ALL);
}
{   // ---- Dearrow ----
    const p = await start({ plugins: ["dearrow"] }), { chat } = p, m = raw(1, { embeds: [{ type: "link", url: "https://a", title: "first" }, video()] }), before = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ titles: [{ votes: 1, title: "A calm title" }], thumbnails: [{ votes: 1, timestamp: 5 }] }) });
    const own = await p.channel([m, raw(2, { embeds: [{ type: "link", url: "https://b", title: "other" }] })]);
    await p.draw();
    const preview = () => chat.row(id(1)).embeds.map(x => [x.title, x.picture?.includes("dearrow-thumb") ?? false]);
    check("the calm title and picture, in their place", preview(), [["first", false], ["A calm title", true]]);
    check("not on another message", seen(p, 2)[1], ["other"]);
    ok("Restore Original", click(p, "Dearrow", "vc-dearrow-toggle", m));
    await p.draw();
    check("back", preview(), [["first", false], ["SHOCKING", false]]);
    click(p, "Dearrow", "vc-dearrow-toggle", m);
    await p.draw();
    chat.set([record({ ...m, embeds: [{ type: "link", url: "https://a", title: "first" }, video({ url: "https://youtu.be/other", title: "new" })] }), own[1]]);
    await p.draw();
    check("the message has another preview now: that one keeps its title", seen(p, 1)[1], ["first", "new"]);
    chat.set(own);
    p.setPlugin("Dearrow", false);
    await p.draw();
    check("off", [preview(), fine(p)], [[["first", false], ["SHOCKING", false]], [[], [], []]]);
    globalThis.fetch = before;
}
{   // ---- ValidUser, ValidReply ----
    const WHO = "600000000000000001", ASKED = "400000000000009999", zoe = { id: WHO, username: "zoe" };
    const server = api(({ url }) => ({ status: 200, body: url.startsWith("/users/") ? zoe : [{ ...raw(0), id: ASKED, content: "the question", author: zoe }] }));
    const p = await start({ plugins: ["validUser", "validReply"], server }), { chat } = p;
    const m = raw(1, { content: `hi <@${WHO}>` }), reply = raw(2, { type: 19, message_reference: { type: 0, channel_id: "1", message_id: ASKED } });
    const own = await p.channel([m, reply, raw(3, { content: `also <@${WHO}>` })]);
    const { getUser } = chat.users, { getMessageByReference } = chat.answers;
    check("as Discord has it", [words(p, 1).includes("@unknown-user"), chat.row(id(2)).referencedMessage], [true, { state: 1 }]);
    ok("both entries", click(p, "ValidUser", "vc-validuser", m) && click(p, "ValidReply", "vc-validreply", reply));
    for (let i = 0; i < 6; i++) { await p.draw(); p.tick(400); }
    await p.draw();
    check("a name for the mention, only in this message", [words(p, 1).includes("@zoe"), words(p, 3).includes("@zoe")], [true, false]);
    check("the message that is answered", chat.row(id(2)).referencedMessage, { state: 0, message: { id: ASKED, username: "zoe", content: "the question" } });
    ok("Discord's stores don't know either, and are as they were", chat.users.getUser(WHO) === undefined && chat.users.getUser === getUser && !Object.hasOwn(chat.users, "getUser")
        && !Object.hasOwn(chat.answers, "getMessageByReference") && chat.answers.getMessageByReference === getMessageByReference);
    ok("nor its messages", chat.screen().messages.every((x, i) => x === own[i]));
    check("the entries are gone", [click(p, "ValidUser", "vc-validuser", m), click(p, "ValidReply", "vc-validreply", reply)], [false, false]);
    chat.people.set(WHO, { id: WHO, username: "Zoe of Discord's" });
    chat.set([record(m), ...own.slice(1)]);
    check("once Discord knows them, its own name counts", words(p, 1).includes("@Zoe of Discord's"), true);
    chat.people.clear();
    chat.set(own);
    p.setPlugin("ValidUser", false);
    p.setPlugin("ValidReply", false);
    await p.draw();
    check("off", [words(p, 1).includes("@unknown-user"), chat.row(id(2)).referencedMessage, fine(p)], [true, { state: 1 }, [[], [], []]]);
}
{   // ---- Discord's own code fails, and Cinder's ----
    const p = await start({ plugins: ["hideMedia"] }), { chat } = p, m = raw(1, { ...FULL, content: "<@600000000000000001>" });
    const own = await p.channel([m]);
    looks(p, "HideMedia").set(id(1), { users: [{ id: "600000000000000001", username: "zoe" }] });
    await p.draw();
    ok("it is drawn with the name", words(p, 1).includes("@zoe"));
    chat.broken = true;
    let threw;
    try { chat.set([record(m)]); } catch (e) { threw = e.message; }
    chat.broken = false;
    ok("an error of Discord's goes on, and its store is as it was", threw === "Discord's own" && !Object.hasOwn(chat.users, "getUser"));
    looks(p, "HideMedia").set(id(1), { hide: true });
    await p.draw();
    let reads = 0;
    chat.set([Object.create(own[0], { stickerItems: { get() { if (!reads++) throw Error("odd"); return own[0].stickerItems; } } })]);
    await p.draw();
    check("Cinder fails at a message that is hidden: it stays hidden", [seen(p, 1), p.reports.includes("look")], [NONE, true]);
}
{   // ---- a slow phone ----
    const p = await start({ plugins: ["hideMedia"] }), { chat } = p;
    await p.channel([raw(1, FULL)]);
    looks(p, "HideMedia").set(id(1), { hide: true });
    for (let n = 2; n < 12; n++) looks(p, "HideMedia").set(id(n), { embeds: [{ index: 0, url: VIDEO, title: "calm" }] });
    await p.draw();
    // Reading this message takes long.
    const slow = n => { const r = record(raw(n, FULL)); return Object.create(r, { embeds: { get() { const end = Date.now() + 6; while (Date.now() < end); return r.embeds; } } }); };
    for (let n = 2; n < 9; n++) chat.set([record(raw(1, FULL)), slow(n)]);
    ok("it is counted, and what hides nothing pauses", p.reports.includes("look-ms-4") && p.reports.includes("look-paused"), p.reports.join());
    chat.set([record(raw(1, FULL)), record(raw(10, FULL))]);
    check("what is hidden stays hidden", [seen(p, 1), seen(p, 10)], [NONE, ALL]);
    p.discord.fire(60000);
    await p.draw();
    check("after a minute again", seen(p, 10)[1], ["calm"]);
}
{   // ---- rows that nobody changes cost nothing ----
    const p = await start({ plugins: ["dearrow"] }), { chat } = p, own = await p.channel(Array.from({ length: 50 }, (_, i) => raw(i, FULL)));
    chat.made.length = 0;
    chat.set([...own]);
    ok("Discord makes them from its own records, once each", chat.made.length === 50 && chat.made.every(m => own.includes(m)));
    looks(p, "Dearrow").set(id(7), { embeds: [{ index: 0, url: VIDEO, title: "calm" }] });
    chat.sent.length = chat.made.length = 0;
    await p.draw();
    check("one change makes and sends one row", [chat.made.length, chat.sent], [1, [[id(7)]]]);
    chat.set([...own]);
    chat.set([...own]);
    check("the changed record is made once", new Set(chat.made.filter(m => m.id === id(7))).size, 1);
}
{   // ---- a long session ----
    const p = await start({ plugins: ["dearrow"] }), { chat } = p, m = n => made(`5${String(n).padStart(17, "0")}`, { channel_id: "1" });
    await p.channel([raw(1, FULL)]);
    looks(p, "Dearrow").set(id(1), { embeds: [{ index: 0, url: VIDEO, title: "calm" }] });
    await p.draw();
    const one = record(raw(1, FULL));
    for (let n = 0; n < 5000; n += 50) chat.set([one, ...Array.from({ length: 50 }, (_, i) => m(n + i))]);
    chat.set([one]);
    await p.draw();
    check("after thousands of messages it is still drawn differently", [seen(p, 1)[1], fine(p)], [["calm"], [[], [], []]]);
}
{   // ---- Discord holds changes back, or another screen is over the chat ----
    const p = await start({ plugins: ["hideMedia"] }), { chat } = p;
    await p.channel([raw(1, FULL)]);
    chat.blocked = true;
    looks(p, "HideMedia").set(id(1), { hide: true });
    await p.draw();
    check("not yet", seen(p, 1), ALL);
    chat.blocked = false;
    p.discord.fire(1000);
    await p.draw();
    check("then", seen(p, 1), NONE);
    chat.covered = true;
    chat.route = "settings";
    chat.set(chat.screen().messages);
    p.setPlugin("HideMedia", false);
    await p.draw();
    check("switched off on another screen", seen(p, 1), NONE);
    chat.covered = false;
    chat.route = "channel-1";
    chat.set(chat.screen().messages);
    await p.draw();
    check("and right when the chat is back", seen(p, 1), ALL);
}
{   // ---- a Discord without it ----
    for (const path of [`${R}MessageWithContent.tsx`, `${N}hooks/useRelativeTimestampUpdates.tsx`, `${N}MessagesHandlers.tsx`]) {
        const chat = discord();
        chat.files[path] = [() => ({ other: 1 }), [], "lazy"];
        const other = makeDiscord(), p = await start({ plugins: ["blurNsfw"], discord: other.files }, chat);
        for (const x of Object.keys(chat.files)) p.discord.r(x);
        await p.rest();
        check(`${path.split("/").at(-1)}: missing, and the plugin says so`, [p.state("message.look"), p.status("BlurNSFW").state], ["missing", "no"]);
        check("told, where nothing can be held back", other.alerts.map(a => [a.title, a.text.includes("BlurNSFW") && a.text.includes("what it shows")]), path.includes("MessageWithContent") ? [["Not protected", true]] : []);
    }
}
{   // ---- the rules by themselves ----
    const m = record(raw(1, FULL));
    ok("no change: the very same", looked(m, undefined, undefined) === m && looked(m, { embeds: [{ index: 5, url: "x", title: "t" }] }) === m && looked(record(raw(1)), { hide: true, blur: true }).attachments.length === 0);
    check("only what is described gets in", lookFrom({ hide: "yes", blur: 1, content: "other", embeds: [{ index: -1, title: "x" }, { index: 0, title: "" }, { index: 1, thumbnail: "http://x" }, null], users: [{ id: "x" }], reply: { id: 5 } }), null);
    check("a long title is cut", lookFrom({ embeds: [{ index: 0, title: "x".repeat(999) }] }).embeds[0].title.length, 256);
    check("no address but https", [lookFrom({ embeds: [{ index: 0, title: "a", thumbnail: "javascript:x" }] }).embeds[0].thumbnail], [undefined]);
    check("hiding wins, lists are added", together([{ hide: true }, undefined, { blur: true, users: [1] }, { users: [2] }]), { hide: true, blur: true, users: [1, 2] });
    check("what a tap can't bring back", [leftOut(m, looked(m, null, "blur")), leftOut(m, looked(m, null, "hide")), leftOut(m, m)], [false, true, false]);
    ok("the class stays", Object.getPrototypeOf(looked(m, { hide: true })) === Object.getPrototypeOf(m));
}
{   // ---- scrolling fast, while everything changes: a row never has anything of another message ----
    let seed = 0;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const wrong = [], SEEDS = +(process.env.SEEDS || 8);
    let rounds = 0, hidden = 0;
    for (let s = 1; s <= SEEDS; s++) {
        seed = s * 7919;
        const p = await start({ plugins: ["blurNsfw", "hideMedia"] }), { chat } = p, channel = ["1", "3"][s % 2];
        const all = Array.from({ length: 40 }, (_, n) => raw(n, { channel_id: channel, content: `m${n}.`, attachments: [file(n)], embeds: [video({ url: `https://${n}`, title: `t${n}.` })] }));
        const now = { hide: new Set(), blur: true, media: true };
        const records = await p.channel(all);
        let at = 0;
        const view = () => chat.set(records.slice(at, at + 12));
        view();
        for (let step = 0; step < 60; step++) {
            const what = random(10), n = random(40);
            if (what < 5) { at = Math.max(0, Math.min(28, at + random(15) - 7)); view(); }
            else if (what === 5 && now.media) { if (!now.hide.delete(n)) now.hide.add(n); click(p, "HideMedia", "vc-hide-media", all[n]); await Promise.resolve(); }
            else if (what === 6) { now.blur = !now.blur; p.setPlugin("BlurNSFW", now.blur); }
            else if (what === 7 && !random(3)) { await p.rest(); now.media = !now.media; p.setPlugin("HideMedia", now.media); await p.rest(); }
            else if (what === 8) { records[n] = record({ ...all[n], content: `m${n}. again` }); view(); }
            else await p.rest();
            // At any moment: only its own.
            for (const { message: r } of chat.list) if (r) {
                const k = String(+r.id.slice(-2)), text = JSON.stringify(r);
                for (const mark of [/m(\d+)\./, /cdn\/(\d+)\./, /"t(\d+)\./]) if ((mark.exec(text)?.[1] ?? k) !== k) wrong.push([s, step, "another message's", k]);
            }
            if (random(4)) continue;
            await p.draw();
            for (const { message: r } of chat.list) if (r) {
                const k = +r.id.slice(-2), gone = now.media && now.hide.has(k), files = gone ? undefined : [channel === "1" && now.blur ? "Hidden picture" : `what is on ${k}`];
                if (gone) hidden++;
                if (JSON.stringify(r.files?.map(f => f.says)) !== JSON.stringify(files) || !r.embeds !== gone) wrong.push([s, step, "not as it should be", k, gone, r.files, files]);
                rounds++;
            }
        }
        if (fine(p).flat().length) wrong.push([s, fine(p)]);
        if (chat.screen().messages.some((m, i) => m !== records[at + i])) wrong.push([s, "Discord's own message is another one"]);
    }
    check(`${SEEDS} times 60 steps: every row is its own message, and as the settings say`, [wrong.length, ...wrong.slice(0, 3)], [0]);
    ok("and there was something to see", rounds > SEEDS * 40 && hidden > SEEDS * 2, `${rounds} ${hidden}`);
}
done();
