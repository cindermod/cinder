// gateway.inject on a phone: messages that only this device has, and changes to messages on screen. Straight into
// Discord's list, with nothing sent. With the plugins' normal files.
import { readFileSync } from "node:fs";
import { startPhone } from "./phone.mjs";
import { api, http, PATH } from "./phone_http.mjs";
import { click, CHANNEL, LISTS, makeChat, ME, message, others, READY, REPLIES, STORE, user, USERS } from "./phone_messages.mjs";
import { check, done, ok } from "./harness.mjs";

const start = async (chat, options = {}) => {
    const server = options.server ?? api(), toasts = [];
    const p = await startPhone({ ...options, system: { ...others("gateway", "rest", "http"), toast: { show(t) { toasts.push(t); } }, ...options.system }, discord: { ...chat.files, ...server.modules, ...options.discord } });
    p.server = server;
    p.toasts = toasts;
    await chat.open(p);
    await chat.receive(p, "MESSAGE_CREATE", message());
    chat.actions.length = 0;
    p.command = async text => { const r = p.C.runCommand(text, CHANNEL); for (let i = 0; i < 6; i++) await chat.rest(p); return r; };
    // To Discord's half, past the runtime's.
    p.direct = (name, value) => globalThis.__link.send(p.discord.session, "gateway.inject", name, JSON.stringify([value]));
    p.last = () => chat.list(p).at(-1);
    return p;
};
const dispatch = (p, action) => p.shim("@webpack/common").FluxDispatcher.dispatch(action);
const bot = (p, m = {}, channel = CHANNEL) => p.shim("@api/Commands").sendBotMessage(channel, m);
const errors = p => p.log.filter(l => l.startsWith("error"));

{   // ---- PreviewMessage, CustomCommands, SilentTyping ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["previewMessage", "customCommands", "silentTyping"], settings: { CustomCommands: { tagsList: { hey: { name: "hey", message: "Hello {{who}}!" } } } } });
    check("ready", [p.state("gateway.inject"), p.failed, errors(p)], ["yes", [], []]);
    const changes = chat.changes;
    ok("a command", await p.command("/preview some **text**"));
    let m = p.last();
    check("your message, as it would look", [m.content, m.author.id, m.author.username, m.author.bot, m.state], ["some **text**", ME, "me", false, "SENT"]);
    ok("only you can see it", m.hasFlag(64) && m.flags === 64);
    ok("Discord draws its list again", chat.changes === changes + 1);
    check("nothing else of Discord's hears of it, and nothing is sent", [chat.actions, p.server.sent], [[], []]);
    await p.command("/hey who:you ephemeral:true");
    m = p.last();
    check("a bot that isn't there", [m.content, m.author.id, m.author.username, m.author.bot], ["Hello you!", "1", "Cinder", true]);
    await p.command("/silenttype value:true");
    ok("SilentTyping's answer", p.last().content === "Silent typing enabled!");
    check("three more messages, each its own", new Set(chat.list(p).map(x => x.id)).size, 4);
    check("Cinder's stores know them", p.shim("cinder/stores").MessageStore.getMessage(CHANNEL, m.id)?.content, "Hello you!");
    ok("and it isn't what was read last", p.shim("@webpack/common").ReadStateStore.lastMessageId(CHANNEL) === chat.list(p)[0].id);
    check("nothing went wrong", [errors(p), p.failed], [[], []]);
    ok("no text in the log", !p.log.some(l => /Hello|some/.test(l)));
}
{   // ---- FriendInvites: the answer of a request ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["friendInvites"], server: api(({ method }) => method === "POST" ? { status: 200, body: { code: "abc", expires_at: "2027-01-01T00:00:00Z", max_uses: 5 } } : { status: 200, body: [] }) });
    await p.command("/create friend invite");
    ok("the link", p.last().content.startsWith("discord.gg/abc · Expires: <t:"));
    await p.command("/view friend invites");
    check("none", p.last().content, "You have no active friend invites!");
}
{   // ---- what a plugin can't make up ----
    const chat = makeChat();
    const p = await start(chat);
    const show = async m => { bot(p, m); await chat.rest(p); return p.last(); };
    let m = await show({ content: "x", flags: 0, type: 7, webhook_id: "5", state: "SENDING", nonce: "1", message_reference: { message_id: "1" }, components: [{ type: 1 }], attachments: [{ id: "1", url: "https://x" }], pinned: true, mentions: [user(20)] });
    check("only text, from this device", [m.flags, m.type, m.state, m.nonce, m.messageReference, m.components, m.attachments, m.pinned, m.mentions], [64, 0, "SENT", undefined, undefined, [], [], false, []]);
    m = await show({ content: "I am ann", author: { ...user(20), username: "ann" } });
    check("nobody else's words: a bot says it", [m.author.id, m.author.bot], ["1", true]);
    const n = chat.list(p).length;
    await show({ content: "x", id: chat.list(p)[0].id });
    check("not in the place of a real message", [chat.list(p).length, chat.list(p)[0].content], [n, "hi"]);
    await show({ content: "x", id: "-5" });
    bot(p, { content: "x" }, "300000000000000005");
    await chat.rest(p);
    check("no other number, and no channel that isn't loaded", [chat.list(p).length, chat.list(p, "300000000000000005").length], [n, 0]);
    chat.bottom = false;
    await show({ content: "x" });
    check("while you read further up, that stays", chat.truncated.at(-1), "bottom");
    m = await show({ content: { a: 1 }, author: null });
    check("no text", [m.content, m.author.username], ["", "Cinder"]);
    ok("two at once are two", bot(p).id !== bot(p).id);

    const said = p.log.length;
    for (const type of ["CHANNEL_UPDATE", "CALL_DELETE", "MESSAGE_DELETE", "READY", "RELATIONSHIP_ADD", "USER_UPDATE", "GUILD_MEMBER_UPDATE", "VOICE_SERVER_UPDATE", "SESSIONS_REPLACE", "constructor"]) for (let i = 0; i < 2; i++)
        globalThis.__native.inject(JSON.stringify({ t: type, d: { id: "1", channel_id: CHANNEL } }));
    await chat.rest(p);
    check("no other event", [globalThis.__native.inject(JSON.stringify({ t: "CHANNEL_UPDATE", d: {} })), chat.actions, p.log.length - said], [false, [], 10]);
}
{   // ---- never taken for a real one ----
    const chat = makeChat(), server = api(({ method }) => method === "GET" ? { status: 200, body: [] } : { status: 200, body: { sent: true } });
    const p = await start(chat, { server });
    const D = p.discord.r, HTTP = D(PATH).HTTP, before = [HTTP.post, D("modules/messages/canEditMessage.tsx").default, D("utils/ReportUtils.tsx").canReportMessage];
    const m = bot(p, { content: "x", author: { ...user(10), username: "me" } }), b = bot(p, { content: "y" });
    check("nothing is hooked before it is needed", before.includes(undefined), false);
    await chat.rest(p);
    const mine = chat.message(p, m.id), cinder = chat.message(p, b.id), real = chat.list(p)[0], own = { ...mine, id: "9", hasFlag: () => false };
    const { default: canEdit } = D("modules/messages/canEditMessage.tsx"), R = D("utils/ReportUtils.tsx"), M = D("modules/report_to_mod/ReportToModUtils.tsx");
    check("not to edit, although it is from you", [canEdit(mine, ME), canEdit(own, ME)], [false, true]);
    check("not to report", [R.canReportMessage(cinder), R.canDeleteAndReportMessage(cinder), M.canReportMessageToMods(cinder)], [false, false, false]);
    check("real ones as before", [R.canReportMessage(real), R.canDeleteAndReportMessage(real), M.canReportMessageToMods(real), R.canReportUser(cinder)], [true, true, true, true]);
    const ask = http(p), result = r => r.then(x => x.status, e => [e.status, e.body.message]);
    const NO = [403, "Stopped by a plugin"], path = `/channels/${CHANNEL}/messages`;
    check("no request changes something with it", [
        await result(ask.patch({ url: `${path}/${m.id}`, body: { content: "z" } })),
        await result(ask.put({ url: `${path}/${m.id}/reactions/x/@me` })),
        await result(ask.put(`/channels/${CHANNEL}/pins/${m.id}`)),
        await result(ask.post({ url: path, body: { content: "z", message_reference: { message_id: m.id, channel_id: CHANNEL } } })),
        await result(ask.post({ url: "/reporting/message", body: { elements: [{ message_id: b.id }] } })),
        await result(ask.post({ url: `${path}/${b.id}/ack`, body: {} })),
        server.sent.length,
    ], [NO, NO, NO, NO, NO, 204, 0]);
    check("everything else goes on", [
        await result(ask.post({ url: path, body: { content: m.id } })),
        await result(ask.get({ url: path, query: { before: m.id, limit: 50 } })),
        await result(ask.del({ url: `${path}/${real.id}` })),
        server.sent.map(s => s.method),
    ], [200, 200, 200, ["POST", "GET", "DELETE"]]);
    let heard;
    check("deleting it is done here", [await result(HTTP.del({ url: `${path}/${m.id}` }, r => { heard = r.status; })), heard, !!chat.message(p, m.id), !!chat.message(p, b.id), server.sent.length], [204, 204, false, true, 3]);
    check("counted, without what it was", p.reports.filter(r => r === "inject-stopped"), Array(6).fill("inject-stopped"));

    // Discord loads the channel again, or starts again.
    const lists = D(LISTS).default;
    lists.commit(lists.get(CHANNEL).with([]));
    await chat.rest(p);
    check("gone after that", chat.list(p), []);
    // A part of Discord that loads later gets the same answer.
    const late = await start(makeChat(), { discord: { "modules/messages/canEditMessage.tsx": [() => ({ default: () => true }), [], "lazy"] } });
    const x = bot(late, { content: "x" });
    await late.settle();
    const lateEdit = late.discord.r("modules/messages/canEditMessage.tsx").default;
    check("later", [lateEdit({ id: x.id }), lateEdit({ id: "5" })], [false, true]);
}
{   // ---- off unless something uses it ----
    const chat = makeChat(), p = await start(chat, { without: ["http.block", "http.url", "http.request", "http.response"] });
    const D = p.discord.r, post = D(PATH).post, { getUser } = D(USERS).default, { getMessageByReference } = D(REPLIES).default, edit = D("modules/messages/canEditMessage.tsx").default;
    await chat.receive(p, "MESSAGE_CREATE", message());
    ok("nothing of Discord's is replaced", D(PATH).post === post && D(USERS).default.getUser === getUser && D(REPLIES).default.getMessageByReference === getMessageByReference && D("modules/messages/canEditMessage.tsx").default === edit);
    bot(p, { content: "x" });
    await p.settle();
    ok("only then", D(PATH).post !== post && D("modules/messages/canEditMessage.tsx").default !== edit && D(USERS).default.getUser === getUser);
}
const reply = more => message({ type: 19, message_reference: { type: 0, channel_id: CHANNEL, message_id: "400000000000009999" }, ...more });
{   // ---- ValidReply: the message a reply answers ----
    const found = { ...message({ content: "the first one", author: user(33) }), id: "400000000000009999" };
    let body = [found];
    const chat = makeChat(), server = api(() => ({ status: 200, body }));
    const p = await start(chat, { plugins: ["validReply"], server });
    const m = reply();
    await chat.receive(p, "MESSAGE_CREATE", m);
    check("Discord doesn't have it", chat.readRef(p, chat.message(p, m.id)).state, 1);
    const load = async x => { const r = click(p, "ValidReply", "vc-validreply", x); for (let i = 0; i < 8; i++) await chat.rest(p); return r; };
    const shown = chat.message(p, m.id), drawn = chat.changes;
    ok("its entry", await load(m));
    check("Discord is told, once for each list", chat.changes, drawn + 2);
    let ref = chat.readRef(p, chat.message(p, m.id));
    check("now it does", [ref.state, ref.message.content, ref.message.author.username], [0, "the first one", "user33"]);
    ok("the reply is drawn again, and is the same otherwise", chat.message(p, m.id) !== shown && JSON.stringify(chat.message(p, m.id)) === JSON.stringify(shown));
    check("a toast says it", p.toasts, ["Reply to user33: the first one"]);
    check("only looked up, nothing changed at Discord", [server.urls(), chat.actions], [[`GET /channels/${CHANNEL}/messages?limit=1&around=400000000000009999`], ["MESSAGE_CREATE"]]);
    // Deleted.
    const gone = reply({ message_reference: { type: 0, channel_id: CHANNEL, message_id: "400000000000008888" } });
    await chat.receive(p, "MESSAGE_CREATE", gone);
    await load(gone);
    check("one that was deleted", chat.readRef(p, chat.message(p, gone.id)).state, 2);
    // What Discord knows itself stays.
    const known = reply({ message_reference: { type: 0, channel_id: CHANNEL, message_id: "400000000000007777" }, referenced_message: { ...message({ content: "real" }), id: "400000000000007777" } });
    await chat.receive(p, "MESSAGE_CREATE", known);
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...known, referenced_message: { ...known.referenced_message, content: "made up" } } });
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...m, referenced_message: { ...found, content: "wrong", id: "400000000000001111" } } });
    await chat.rest(p);
    check("not over what Discord has, and no other message", [chat.readRef(p, chat.message(p, known.id)).message.content, chat.readRef(p, chat.message(p, m.id)).message.content], ["real", "the first one"]);
    // Discord gets it after all: its own counts.
    await chat.receive(p, "MESSAGE_CREATE", reply({ referenced_message: { ...found, content: "edited" } }));
    check("Discord's own comes first", chat.readRef(p, chat.message(p, m.id)).message.content, "edited");
    check("nothing went wrong", [errors(p), p.failed], [[], []]);
}
{   // ---- ValidUser: names for people Discord doesn't know ----
    const chat = makeChat(), server = api(({ url }) => ({ status: 200, body: { ...user(+url.slice(-2)), username: "zoe", global_name: "Zoe", token: "SECRET" } }));
    const p = await start(chat, { plugins: ["validUser"], server });
    globalThis.setTimeout = f => { setImmediate(f); return 0; };
    const m = message({ content: `<@${user(44).id}> and <@${user(20).id}>`, mentions: [user(20)] }), U = p.discord.r(USERS).default;
    await chat.receive(p, "MESSAGE_CREATE", m);
    check("unknown", U.getUser(user(44).id), undefined);
    ok("its entry", click(p, "ValidUser", "vc-validuser", m));
    for (let i = 0; i < 12; i++) { p.tick(500); await chat.rest(p); }
    check("known", [U.getUser(user(44).id)?.globalName, U.getUser(user(20).id)?.username, U.getUser("5")], ["Zoe", "user20", undefined]);
    check("mentioned in the message", chat.message(p, m.id).mentions, [user(20).id, user(44).id]);
    check("nobody's name changes", (dispatch(p, { type: "MESSAGE_UPDATE", message: { ...m, mentions: [user(20, { username: "other" }), user(10, { username: "other" }), { id: "x" }] } }), await chat.rest(p), [U.getUser(user(20).id).username, U.getUser(ME).username, chat.message(p, m.id).mentions.length]), ["user20", "me", 2]);
    const two = message({ content: `<@${user(44).id}>` });
    await chat.receive(p, "MESSAGE_CREATE", two);
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...two, mentions: [user(44), user(45)] } });
    await chat.rest(p);
    check("in a second message too", [chat.message(p, two.id).mentions, U.getUser(user(45).id)?.username], [[user(44).id, user(45).id], "user45"]);
    p.direct("update", { id: two.id, channel_id: CHANNEL, changes: { mentions: [user(45)] } });
    await chat.rest(p);
    check("only once", chat.message(p, two.id).mentions.length, 2);
    await chat.receive(p, "MESSAGE_CREATE", message({ author: user(44, { username: "zoe2" }) }));
    check("Discord's own comes first", U.getUser(user(44).id).username, "zoe2");
    check("the action that signs you in as somebody isn't used", chat.actions.filter(a => !a.startsWith("MESSAGE_")), []);
}
{   // ---- changes to a message on screen ----
    const chat = makeChat();
    const p = await start(chat, { without: ["gateway.rewrite"] });
    const file = { id: "500000000000000001", filename: "a.png", url: "https://cdn/a.png", flags: 4, content_scan_version: 3 }, card = { type: "link", url: "https://x", title: "T", content_scan_version: 2, thumbnail: { url: "https://t/1", proxy_url: "https://p/1", width: 5, height: 5 } };
    const m = message({ pinned: true, attachments: [file], embeds: [card], sticker_items: [{ id: "600000000000000001", name: "s", format_type: 1, extra: 1 }], components: [{ type: 1, id: 1 }],
        message_snapshots: [{ message: { content: "f", attachments: [{ ...file, id: "500000000000000002" }], embeds: [] } }] });
    await chat.receive(p, "MESSAGE_CREATE", m);
    const raw = () => p.shim("cinder/stores").MessageStore.getRawMessage(CHANNEL, m.id), now = () => chat.message(p, m.id);
    const update = async f => { dispatch(p, { type: "MESSAGE_UPDATE", message: { ...raw(), ...f } }); await chat.rest(p); };
    const first = JSON.stringify(now());
    let sent = 0;
    const link = globalThis.__link, send = link.send;
    link.send = (s, id, ...a) => { if (id === "gateway.inject") sent++; return send(s, id, ...a); };
    await update({});
    check("nothing different: nothing happens", [sent, JSON.stringify(now()) === first], [0, true]);
    await update({ content: "other", author: user(21), flags: 2, type: 5, pinned: false, edited_timestamp: "2026-12-05T00:00:00Z", reactions: [{}], poll: {}, webhook_id: "1" });
    check("nothing else can change", [sent, JSON.stringify(now()) === first], [0, true]);
    await update({ attachments: [{ ...file, flags: 12, url: "https://evil" }], embeds: [{ ...card, title: "U", url: "https://evil", description: "evil" }], message_snapshots: [{ message: { content: "evil", attachments: [{ ...file, id: "500000000000000002", flags: 12 }] } }] });
    check("a file is only marked, a preview gets another title", [now().attachments, now().embeds[0].rawTitle, now().embeds[0].url, now().embeds[0].rawDescription, now().embeds[0].contentScanVersion], [[{ ...file, flags: 12 }], "U", "https://x", undefined, 2]);
    check("a forwarded one the same", [now().messageSnapshots[0].message.content, now().messageSnapshots[0].message.attachments[0].flags, now().messageSnapshots[0].constructor.name], ["f", 12, "Snapshot"]);
    const empty = { attachments: [], embeds: [], sticker_items: [], components: [], message_snapshots: [{ message: { content: "f", attachments: [], embeds: [] } }] };
    await update(empty);
    check("hidden", [now().attachments, now().embeds, now().stickerItems, now().components, now().messageSnapshots[0].message.attachments], [[], [], [], [], []]);
    p.direct("update", { id: m.id, channel_id: CHANNEL, changes: empty });
    await update({ attachments: m.attachments, embeds: m.embeds, sticker_items: m.sticker_items, components: [{ type: 2, custom_id: "evil" }], message_snapshots: m.message_snapshots });
    check("shown again exactly as Discord had it", JSON.stringify({ ...now(), embeds: 0 }), JSON.stringify({ ...JSON.parse(first), embeds: 0 }));
    check("the preview too", [now().embeds[0].rawTitle, now().embeds[0].contentScanVersion, now().embeds[0].thumbnail], ["T", 2, { url: "https://t/1", proxyURL: "https://p/1", width: 5, height: 5, srcIsAnimated: false }]);
    ok("still a message of Discord's", now().hasFlag(0) === false && now().constructor.name === "Message");
    check("its other stores hear nothing", chat.actions, ["MESSAGE_CREATE"]);

    // Hidden before Discord had it, by a part that isn't here: Cinder's copy has to do.
    const bare = message({ attachments: [], embeds: [], components: [], message_snapshots: [{ message: { content: "f" } }] });
    await chat.receive(p, "MESSAGE_CREATE", bare);
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...bare, attachments: [{ ...file, secret: 1 }], embeds: [card], components: [{ type: 2, custom_id: "x" }], sticker_items: [{ id: "6", name: "s", format_type: 1 }], message_snapshots: [{ message: { content: "evil" } }] } });
    await chat.rest(p);
    const b = chat.message(p, bare.id);
    check("only fields plugins may see, and no button", [b.attachments[0].filename, b.attachments[0].secret, b.embeds[0].rawTitle, b.components, b.stickerItems.length, b.pinned, b.messageSnapshots[0].message.content], ["a.png", undefined, "T", [], 1, false, "f"]);
    const forward = content => ({ type: "MESSAGE_UPDATE", message: { ...bare, message_snapshots: [{ message: { content, attachments: [file] } }] } }), inside = () => { const s = chat.message(p, bare.id).messageSnapshots[0].message; return [s.content, s.attachments.length]; };
    dispatch(p, forward("evil"));
    await chat.rest(p);
    check("a forwarded one never gets another text", inside(), ["f", 0]);
    dispatch(p, forward("f"));
    await chat.rest(p);
    check("but its files", inside(), ["f", 1]);
    const drawn = chat.changes;
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...bare, id: "400000000000000001", attachments: [file] } });
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...bare, channel_id: "3", attachments: [file] } });
    await chat.rest(p);
    check("one that isn't on screen", [p.failed, chat.changes], [[], drawn]);
}
{   // ---- a Discord without it ----
    for (const changed of [{ [LISTS]: () => ({ default: class { } }) }, { [STORE]: () => ({ default: {} }) }, { "modules/messages/MessageRecordUtils.tsx": () => ({}) }]) {
        const p = await startPhone({ discord: makeChat({ changed }).files });
        check("missing", [p.state("gateway.inject"), p.failed], ["missing", []]);
    }
    const chat = makeChat({ without: ["modules/messages/canEditMessage.tsx", "utils/ReportUtils.tsx", "modules/report_to_mod/ReportToModUtils.tsx", "stores/DimensionStore.tsx", USERS, REPLIES, "records/UserRecord.tsx"] });
    const p = await startPhone({ discord: chat.files });
    await chat.open(p);
    const m = reply();
    await chat.receive(p, "MESSAGE_CREATE", m);
    bot(p, { content: "x", author: user(10) });
    dispatch(p, { type: "MESSAGE_UPDATE", message: { ...m, referenced_message: null, mentions: [user(50)] } });
    await chat.rest(p);
    check("with less of Discord it does less", [p.failed, chat.list(p).at(-1).author.id, p.reports.filter(r => r === "inject-open")], [[], "1", ["inject-open"]]);
}
{   // ---- as it ships for now: off, and the plugins that need it say so ----
    const loader = readFileSync(new URL("../platform/ios/Loader/Loader.m", import.meta.url), "utf8");
    const off = ["gateway.inject", "gateway.rewrite"];
    check("the app leaves both out", [off.every(id => /notReady = .*;/.exec(loader)[0].includes(`@"${id}"`)), /in notReady\) if \(!\[CinderHost.shared.triedFeatures containsObject:feature\]\) \[without addObject:feature\];/.test(loader), /CinderHookReactNative\(without,/.test(loader)], [true, true, true]);
    const chat = makeChat(), p = await start(chat, { plugins: ["validUser", "iLoveSpam", "previewMessage", "silentTyping"], without: off, system: others("gateway") });
    check("not there", off.map(p.state), ["no", "no"]);
    check("off, with the reason; those that only answer the user are on (phone_answer_test.mjs)", ["ValidUser", "iLoveSpam", "PreviewMessage", "SilentTyping"].map(n => { const s = p.status(n); return [s.started, ...s.missing, ...s.without]; }),
        [[false, "gateway.inject"], [false, "gateway.rewrite"], [true], [true]]);
    const m = message();
    bot(p, { content: "x" });
    chat.socket(p).receiveDispatch(m, "MESSAGE_CREATE");
    await chat.rest(p);
    check("events go straight through, and nothing is shown", [chat.order.at(-1)[1] === m, chat.list(p).at(-1).id], [true, m.id]);
}
{   // ---- the runtime's half alone, as Discord's Phoenix client uses it ----
    const p = await startPhone({ client: ["gateway.inject"] });
    p.client.state("gateway.inject", "yes");
    const m = bot(p, { content: "x", components: [1] });
    await p.settle();
    check("show", p.sent.filter(s => s[0] === "gateway.inject"), [["gateway.inject", "show", { id: m.id, channel_id: CHANNEL, content: "x", author: m.author }]]);
    dispatch(p, { type: "MESSAGE_UPDATE", message: { id: "5", channel_id: "6", content: "y", embeds: [] } });
    await p.settle();
    check("update", p.sent.at(-1), ["gateway.inject", "update", { id: "5", channel_id: "6", changes: { embeds: [] } }]);
    p.client.state("gateway.inject", "missing");
    check("no message", [globalThis.__native.inject('{"t":"MESSAGE_CREATE"}'), globalThis.__native.inject('{"t":"MESSAGE_UPDATE","d":{"id":"1"}}')], [false, false]);
    check("nobody there", globalThis.__native.inject(JSON.stringify({ t: "MESSAGE_CREATE", d: { id: "1", channel_id: "2" } })), false);
}
done();
