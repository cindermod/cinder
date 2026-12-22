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
{   // ---- a Discord without it ----
    for (const changed of [{ [LISTS]: () => ({ default: class { } }) }, { [STORE]: () => ({ default: {} }) }]) {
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
    const chat = makeChat(), p = await start(chat, { plugins: ["previewMessage", "iLoveSpam", "silentTyping"], without: off, system: others("gateway") });
    check("not there", off.map(p.state), ["no", "no"]);
    check("off, with the reason; one that only loses something is on", ["PreviewMessage", "iLoveSpam", "SilentTyping"].map(n => { const s = p.status(n); return [s.started, ...s.missing, ...s.without]; }),
        [[false, "gateway.inject"], [false, "gateway.rewrite"], [true, "gateway.inject"]]);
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
    const before = p.sent.length;
    dispatch(p, { type: "MESSAGE_UPDATE", message: { id: "5", channel_id: "6", content: "y", embeds: [] } });
    await p.settle();
    check("a message that is there isn't changed here (message.look)", p.sent.length, before);
    p.client.state("gateway.inject", "missing");
    check("no message", [globalThis.__native.inject('{"t":"MESSAGE_CREATE"}'), globalThis.__native.inject('{"t":"MESSAGE_UPDATE","d":{"id":"1"}}')], [false, false]);
    check("nobody there", globalThis.__native.inject(JSON.stringify({ t: "MESSAGE_CREATE", d: { id: "1", channel_id: "2" } })), false);
}
done();
