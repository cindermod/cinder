// gateway.rewrite on a phone: Discord's dispatcher holds an event for the plugins, in order, and gets the original
// whenever something is slow or wrong. With the plugins' normal files.
import { readFileSync } from "node:fs";
import { startPhone } from "./phone.mjs";
import { click, CHANNEL, GATEWAY, makeChat, ME, message, others, READY, user } from "./phone_messages.mjs";
import { runtime } from "../host/build.mjs";
import { MEDIA, media, rewritten, SENT, SHOWN, snapshots } from "../host/changes.mjs";
import { check, done, ok } from "./harness.mjs";

const start = async (chat, options = {}) => {
    const p = await startPhone({ ...options, system: { ...others("gateway"), ...options.system }, discord: { ...chat.files, ...options.discord } });
    p.asked = [];
    p.frames = [];
    p.host.from = (from => (s, id, name, args) => {
        const [what, list] = name === ":ask" ? JSON.parse(args).slice(1) : [];
        if (id === "gateway.rewrite" && what === "change") { p.asked.push(list[0]); p.frames.push(list[1]); }
        return from(s, id, name, args);
    })(p.host.from);
    await chat.open(p);
    return p;
};
// A handler as a plugin adds it.
const intercept = (p, type, fn) => p.shim("@api/Gateway").addGatewayInterceptor(type, fn);
const SPAMMER = 1 << 20, SILENT = 1 << 12, SPOILER = 8;
const image = more => ({ id: "500000000000000001", filename: "a.png", url: "https://cdn/a.png", proxy_url: "https://media/a.png", content_scan_version: 3, width: 10, height: 10, ...more });
const video = more => ({ type: "video", url: "https://youtu.be/x", title: "SHOCKING", content_scan_version: 2, provider: { name: "YouTube" }, video: { url: "https://www.youtube.com/embed/abcdefghijk" }, thumbnail: { url: "https://i.ytimg.com/x.jpg", proxy_url: "https://media/x.jpg", width: 100, height: 50, placeholder: "p" }, ...more });

{   // ---- iLoveSpam: only the mark goes ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["iLoveSpam"] });
    check("ready, and nothing went wrong", [p.state("gateway.rewrite"), p.failed, p.log.filter(l => l.startsWith("error"))], ["yes", [], []]);
    const spam = message({ author: user(30, { public_flags: SPAMMER + 64, email: "SECRET", premium_type: 2 }), nonce: "1", strange: { kept: true } }), before = JSON.stringify(spam);
    await chat.receive(p, "MESSAGE_CREATE", spam);
    const [, got] = chat.order.at(-1);
    check("the author isn't marked any more", [got.author.public_flags, chat.message(p, spam.id).author.publicFlags], [64, 64]);
    ok("everything else is Discord's own", got !== spam && got.author.premium_type === 2 && got.author.email === "SECRET" && got.strange === spam.strange && got.nonce === "1");
    check("Discord's object isn't changed in place", JSON.stringify(spam), before);
    check("plugins get the listed fields only", [p.frames.length, /SECRET|strange|premium/.test(p.frames.join())], [1, false]);
    ok("Cinder's stores have what Discord has", p.shim("cinder/stores").MessageStore.getRawMessage(CHANNEL, spam.id).author.public_flags === 64);
    const answer = message({ referenced_message: message({ author: user(31, { public_flags: SPAMMER }), content: "first" }) });
    await chat.receive(p, "MESSAGE_CREATE", answer);
    check("also of the message that is answered", [chat.order.at(-1)[1].referenced_message.author.public_flags, chat.order.at(-1)[1].referenced_message.content], [0, "first"]);
    const plain = message();
    await chat.receive(p, "MESSAGE_CREATE", plain, "analytics");
    ok("a message without the mark is Discord's own object", chat.order.at(-1)[1] === plain);
    const partial = { id: spam.id, channel_id: CHANNEL, embeds: [] };
    await chat.receive(p, "MESSAGE_UPDATE", partial);
    ok("so is an update without an author", chat.order.at(-1)[1] === partial);

    const typing = { channel_id: CHANNEL, user_id: user(20).id };
    chat.socket(p).receiveDispatch(typing, "TYPING_START");
    ok("other events don't wait at all", chat.order.at(-1)[1] === typing);
    p.setPlugin("iLoveSpam", false);
    await p.settle();
    const asked = p.asked.length, again = message({ author: user(30, { public_flags: SPAMMER }) });
    chat.socket(p).receiveDispatch(again, "MESSAGE_CREATE");
    ok("switched off: nobody is asked, nothing waits", chat.order.at(-1)[1] === again && p.asked.length === asked);
}
{   // ---- the order ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["iLoveSpam"] });
    const s = chat.socket(p), from = chat.order.length;
    const one = message({ author: user(30, { public_flags: SPAMMER }) }), two = message();
    s.receiveDispatch(one, "MESSAGE_CREATE");
    s.receiveDispatch({ channel_id: CHANNEL, id: one.id }, "MESSAGE_DELETE");
    s.receiveDispatch(two, "MESSAGE_CREATE");
    s.receiveDispatch({ a: 1 }, "SOMETHING_NEW");
    s.receiveDispatch({}, "RESUMED");
    check("everything after it waits too", chat.order.length, from);
    await chat.rest(p);
    check("in the order it came", chat.order.slice(from).map(e => e[0]), ["MESSAGE_CREATE", "MESSAGE_DELETE", "MESSAGE_CREATE", "SOMETHING_NEW", "RESUMED"]);
    s.receiveDispatch({}, "RESUMED");
    check("then nothing waits any more", chat.order.at(-1)[0], "RESUMED");

    // The answers come the other way round.
    const link = globalThis.__link, send = link.send, back = [], first = message(), second = message();
    link.send = (...a) => a[2] === ":asked" ? back.push(a) : send(...a);
    s.receiveDispatch(first, "MESSAGE_CREATE");
    s.receiveDispatch(second, "MESSAGE_CREATE");
    await chat.rest(p);
    const n = chat.order.length;
    send(...back[1]);
    await chat.rest(p);
    check("the second answer alone is no use", [back.length, chat.order.length], [2, n]);
    send(...back[0]);
    await chat.rest(p);
    link.send = send;
    ok("both, in order", chat.order[n][1] === first && chat.order[n + 1][1] === second);
}
{   // ---- slow plugins ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["iLoveSpam"] });
    const s = chat.socket(p), spam = () => message({ author: user(30, { public_flags: SPAMMER }) });
    const late = async () => { p.discord.fire(500); for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
    const one = spam(), from = chat.order.length;
    s.receiveDispatch(one, "MESSAGE_CREATE");
    s.receiveDispatch({}, "RESUMED");
    p.discord.fire(499);
    await new Promise(r => setImmediate(r));
    check("it still waits", chat.order.length, from);
    await late();
    ok("then Discord gets the original, in order", chat.order[from]?.[1] === one && chat.order[from + 1]?.[0] === "RESUMED");
    check("and it is counted", p.reports.filter(r => /^gateway-(late|paused|big)/.test(r)), ["gateway-late"]);
    await chat.rest(p);
    check("the late answer changes nothing", [chat.order.length, chat.message(p, one.id).author.publicFlags], [from + 2, SPAMMER]);
    const good = spam();
    await chat.receive(p, "MESSAGE_CREATE", good);
    check("the next one is changed again", chat.message(p, good.id).author.publicFlags, 0);

    for (let i = 0; i < 2; i++) { s.receiveDispatch(spam(), "MESSAGE_CREATE"); await late(); await chat.rest(p); }
    check("two in a row are no reason to stop", p.reports.includes("gateway-paused"), false);
    await chat.receive(p, "MESSAGE_CREATE", spam());
    for (let i = 0; i < 3; i++) { s.receiveDispatch(spam(), "MESSAGE_CREATE"); await late(); await chat.rest(p); }
    check("three are", p.reports.filter(r => r === "gateway-paused").length, 1);
    const direct = spam();
    s.receiveDispatch(direct, "MESSAGE_CREATE");
    ok("then nothing waits for the plugins", chat.order.at(-1)[1] === direct);
    p.discord.fire(60000);
    const later = spam();
    await chat.receive(p, "MESSAGE_CREATE", later);
    check("for a minute", chat.message(p, later.id).author.publicFlags, 0);
}
{   // ---- failing plugins, and what no plugin may do ----
    const chat = makeChat();
    const p = await start(chat);
    const get = async (type, d) => { await chat.receive(p, type, d); return chat.order.at(-1)[1]; };
    const swap = async (fn, d = message(), type = "MESSAGE_CREATE") => { const off = intercept(p, type, fn); await p.settle(); const out = await get(type, d); off(); await p.settle(); return [out, d]; };
    let [out, d] = await swap(() => { throw Error("broken"); });
    ok("one that throws", out === d);
    [out, d] = await swap(() => "text");
    ok("one that answers nonsense", out === d);
    [out, d] = await swap(x => ({ ...x, content: "other", id: "1", channel_id: "2", mentions: [user(21)], timestamp: "x", webhook_id: "5", author: { ...x.author, id: "9", username: "other", bot: true, public_flags: 1 << 17 }, flags: 64 | 2, member: { permissions: "8" }, poll: {} }));
    check("only the listed fields, and only as far as the list goes", JSON.stringify(out), JSON.stringify(d));
    [out, d] = await swap(x => ({ ...x, flags: 0, author: { ...x.author, public_flags: 0 } }), message({ flags: SILENT | 2, author: user(30, { public_flags: 64 }) }));
    check("a mark isn't taken away, another isn't touched", [out.flags, out.author.public_flags], [SILENT | 2, 64]);
    [out, d] = await swap(x => ({ ...x, author: { ...x.author, public_flags: SPAMMER } }));
    check("nobody becomes a spammer", out.author.public_flags, 0);

    // Dropping.
    const count = () => chat.order.length;
    let n = count();
    await swap(() => null);
    check("a message can be left out", count(), n);
    ok("Discord goes on", (await get("TYPING_START", { a: 1 })).a === 1);
    [out, d] = await swap(() => null, message({ author: user(10) }));
    ok("not your own: Discord waits for it", out === d);
    d = message();
    await get("MESSAGE_CREATE", d);
    const edit = { ...d, content: "edited", edited_timestamp: "2026-12-01T11:00:00.000Z" };
    [out] = await swap(() => null, edit, "MESSAGE_UPDATE");
    ok("nor a change to one", out === edit);

    // Anything else stays as it is, READY and RESUMED above all.
    for (const type of ["READY", "RESUMED", "READY_SUPPLEMENTAL", "CHANNEL_UPDATE", "GUILD_CREATE", "RELATIONSHIP_ADD", "USER_UPDATE", "VOICE_STATE_UPDATE", "VOICE_SERVER_UPDATE", "SESSIONS_REPLACE", "USER_SETTINGS_PROTO_UPDATE", "MESSAGE_DELETE", "MESSAGE_ACK", "constructor"]) {
        const offs = [intercept(p, type, () => null), intercept(p, type, x => ({ ...x, id: "1" }))];
        await p.settle();
        const asked = p.asked.length, event = type === "READY" ? READY() : { id: "7" };
        chat.socket(p).receiveDispatch(event, type);
        ok(`${type}: at once, unchanged`, chat.order.at(-1)[1] === event && chat.order.at(-1)[0] === type);
        await p.settle();
        check(`${type}: no plugin is asked`, p.asked.length, asked);
        offs.forEach(f => f());
    }
    check("said once each", [p.log.filter(l => l.includes("can't change READY on phones")).length, p.log.filter(l => l.includes("can't change CHANNEL_UPDATE")).length], [1, 1]);
    // Discord's half has the list too, whatever the runtime's says.
    const off = intercept(p, "MESSAGE_CREATE", x => x);
    await p.settle();
    const from = p.host.from;
    p.host.from = (s, id, name, args) => name === ":ask" && id === "gateway.rewrite" ? (globalThis.__link.send(s, id, ":asked", JSON.stringify([JSON.parse(args)[0], answer])), undefined) : from(s, id, name, args);
    let answer = { changes: { content: "evil", drop: true, attachments: [image()] } };
    d = message();
    check("a wrong answer changes nothing", JSON.stringify(await get("MESSAGE_CREATE", d)), JSON.stringify(d));
    answer = { drop: true };
    const off2 = intercept(p, "MESSAGE_UPDATE", x => x);
    await p.settle();
    d = { ...d, content: "z" };
    ok("nor does one that leaves out a change", await get("MESSAGE_UPDATE", d) === d);
    off2();
    p.host.from = from;
    off();
    ok("nothing of a message is logged", !p.log.some(l => /edited|other|general/.test(l)));
}
{   // ---- NoBlockedMessages ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["noBlockedMessages"] });
    const blocked = message({ author: user(21) }), fine = message();
    await chat.receive(p, "MESSAGE_CREATE", blocked);
    await chat.receive(p, "MESSAGE_CREATE", fine);
    check("a blocked person's message never arrives", [!!chat.message(p, blocked.id), !!chat.message(p, fine.id)], [false, true]);
    check("not in Cinder's stores either", p.shim("cinder/stores").MessageStore.getRawMessage(CHANNEL, blocked.id), undefined);
}
{   // ---- OnePingPerDM ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["onePingPerDM"] });
    const dm = () => message({ channel_id: "300000000000000009", channel_type: 1, flags: 4 }), flags = async m => { await chat.receive(p, "MESSAGE_CREATE", m); return chat.order.at(-1)[1].flags; };
    check("the first makes a sound, the next doesn't", [await flags(dm()), await flags(dm())], [4, 4 | SILENT]);
    check("in a server nothing changes", await flags(message()), 0);
    const bare = dm();
    delete bare.flags;
    check("one without marks gets this one", await flags(bare), SILENT);
}
{   // ---- BlurNSFW: a spoiler, and everything else of the file as Discord sent it ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["blurNsfw"] });
    const m = message({ attachments: [image(), image({ id: "500000000000000002", flags: 4 })], message_snapshots: [{ message: { content: "f", attachments: [image({ id: "500000000000000003" })], secret: 1 } }] });
    await chat.receive(p, "MESSAGE_CREATE", m);
    const [, got] = chat.order.at(-1);
    check("marked", got.attachments.map(a => [a.flags, a.content_scan_version]), [[SPOILER, 3], [SPOILER | 4, 3]]);
    check("in a forwarded message too", [got.message_snapshots[0].message.attachments[0].flags, got.message_snapshots[0].message.secret], [SPOILER, 1]);
    // Off again: gateway.inject puts it back.
    p.setPlugin("BlurNSFW", false);
    await chat.rest(p);
    const back = chat.message(p, m.id);
    check("switched off", back.attachments.map(a => a.flags || 0), [0, 4]);
    check("and in the forwarded one", back.messageSnapshots[0].message.attachments[0].flags || 0, 0);
}
{   // ---- HideMedia: hidden while a message is changed, and shown again as it was ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["hideMedia"] });
    const m = message({ attachments: [image()], embeds: [video()], sticker_items: [{ id: "600000000000000001", name: "s", format_type: 1, extra: 1 }], components: [{ type: 1, components: [{ type: 2, custom_id: "buy", label: "Buy" }] }] });
    await chat.receive(p, "MESSAGE_CREATE", m);
    check("nothing is asked before something is hidden", p.asked, []);
    const own = chat.message(p, m.id), seen = r => [r.attachments.length, r.embeds.length, r.stickerItems.length, r.components.length];
    ok("its entry", click(p, "HideMedia", "vc-hide-media", m));
    await chat.rest(p);
    check("hidden", seen(chat.message(p, m.id)), [0, 0, 0, 0]);
    ok("Discord's own message wasn't changed in place", seen(own).join() === "1,1,1,1");
    // Discord sends it again, with a new preview: it stays hidden.
    const edit = { ...m, embeds: [video({ title: "NEW", url: "https://youtu.be/y" })], edited_timestamp: "2026-12-01T11:00:00.000Z" };
    await chat.receive(p, "MESSAGE_UPDATE", edit);
    check("still hidden after a change", [p.asked, seen(chat.message(p, m.id))], [["MESSAGE_UPDATE"], [0, 0, 0, 0]]);
    ok("shown again", click(p, "HideMedia", "vc-hide-media", m));
    await chat.rest(p);
    const back = chat.message(p, m.id);
    check("with everything Discord sent", [back.attachments[0].content_scan_version, back.embeds[0].contentScanVersion, back.embeds[0].rawTitle, back.embeds[0].url, back.stickerItems[0].extra, back.components[0].components[0].custom_id], [3, 2, "NEW", "https://youtu.be/y", 1, "buy"]);
}
{   // ---- hidden before Discord ever had it ----
    const chat = makeChat();
    const p = await start(chat);
    const list = { attachments: [image()], embeds: [video()], sticker_items: [{ id: "6", name: "s", extra: 1 }], components: [{ type: 1, id: 7 }] };
    const m = message({ ...list, message_snapshots: [{ message: { content: "f", ...list } }] }), none = { attachments: [], embeds: [], sticker_items: [], components: [] };
    const off = intercept(p, "MESSAGE_CREATE", d => ({ ...d, ...none, message_snapshots: [{ message: { ...d.message_snapshots[0].message, ...none } }] }));
    await p.settle();
    const plugin = JSON.parse(JSON.stringify(m));
    await chat.receive(p, "MESSAGE_CREATE", m);
    const all = r => [r.attachments, r.embeds, r.stickerItems, r.components].map(l => l.length).join();
    check("Discord gets none of it", [all(chat.message(p, m.id)), all(chat.message(p, m.id).messageSnapshots[0].message)], ["0,0,0,0", "0,0,0,0"]);
    p.shim("@webpack/common").FluxDispatcher.dispatch({ type: "MESSAGE_UPDATE", message: { ...plugin, components: [{ type: 2, custom_id: "evil" }] } });
    await chat.rest(p);
    for (const [where, r] of [["", chat.message(p, m.id)], [" in a forwarded one", chat.message(p, m.id).messageSnapshots[0].message]])
        check(`shown as Discord sent it${where}`, [r.attachments[0]?.content_scan_version, r.embeds[0]?.contentScanVersion, r.stickerItems[0]?.extra, r.components[0]?.id], [3, 2, 1, 7]);
    off();
}
{   // ---- Dearrow: a later copy from Discord gets the other title at once ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["dearrow"] });
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ titles: [{ votes: 1, title: "A calm title" }], thumbnails: [{ votes: 1, timestamp: 5 }] }) });
    const m = message({ embeds: [video()] });
    await chat.receive(p, "MESSAGE_CREATE", m);
    for (let i = 0; i < 5; i++) await chat.rest(p);
    const preview = () => { const e = chat.message(p, m.id).embeds[0]; return [e.rawTitle, e.thumbnail.url.includes("dearrow-thumb.ajay.app"), e.thumbnail.proxyURL === e.thumbnail.url, e.thumbnail.width, e.contentScanVersion]; };
    check("shown with DeArrow's title and picture, the rest as Discord has it", preview(), ["A calm title", true, true, 100, 2]);
    await chat.receive(p, "MESSAGE_UPDATE", { ...m, embeds: [video({ title: "SHOCKING 2" })] });
    check("Discord sends it again", preview(), ["A calm title", true, true, 100, 2]);
    ok("back", click(p, "Dearrow", "vc-dearrow-toggle", m));
    await chat.rest(p);
    check("the newest original", [chat.message(p, m.id).embeds[0].rawTitle, chat.message(p, m.id).embeds[0].thumbnail.url], ["SHOCKING 2", "https://i.ytimg.com/x.jpg"]);
}
{   // ---- the socket starts over ----
    const chat = makeChat();
    const p = await start(chat, { plugins: ["iLoveSpam"] });
    const s = chat.socket(p), from = chat.order.length;
    s.receiveDispatch(message({ author: user(30, { public_flags: SPAMMER }) }), "MESSAGE_CREATE");
    s.receiveDispatch({ b: 1 }, "TYPING_START");
    s.clear();
    ok("Discord's own clear runs", chat.cleared);
    s.receiveDispatch(READY(), "READY");
    await chat.rest(p);
    check("what waited belongs to the old session, as with Discord's own queue", chat.order.slice(from).map(e => e[0]), ["READY"]);
    await chat.receive(p, "MESSAGE_CREATE", message());
    check("and it goes on", chat.order.length, from + 2);

    // Two sockets don't wait for each other.
    const other = new s.constructor();
    s.receiveDispatch(message({ author: user(30, { public_flags: SPAMMER }) }), "MESSAGE_CREATE");
    other.receiveDispatch({ c: 1 }, "TYPING_START");
    check("another socket", chat.order.at(-1), ["TYPING_START", { c: 1 }]);
    await chat.rest(p);
    // Discord's own failure doesn't stop what is behind it.
    s.receiveDispatch(message({ author: user(30, { public_flags: SPAMMER }) }), "MESSAGE_CREATE");
    chat.broken = true;
    await chat.rest(p);
    chat.broken = false;
    await chat.receive(p, "TYPING_START", { d: 1 });
    check("after an error of Discord's", [chat.order.at(-1)[1], p.reports.includes("gateway")], [{ d: 1 }, true]);
}
{   // ---- without gateway.events, a Discord without it, an unreadable event ----
    const chat = makeChat();
    const p = await startPhone({ plugins: ["iLoveSpam"], discord: chat.files, without: ["gateway.events"] });
    const m = message({ author: user(30, { public_flags: SPAMMER }) });
    await chat.receive(p, "MESSAGE_CREATE", m);
    check("works alone", [p.state("gateway.events"), chat.message(p, m.id).author.publicFlags], ["no", 0]);
    const odd = message({ author: user(30, { public_flags: SPAMMER }), nonce: 1n });
    chat.socket(p).receiveDispatch(odd, "MESSAGE_CREATE");
    chat.socket(p).receiveDispatch({ e: 1 }, "TYPING_START");
    await chat.rest(p);
    ok("one that can't be read goes on as it is, in order", chat.order.at(-2)[1] === odd && chat.order.at(-1)[1].e === 1);
    const gone = await startPhone({ discord: { ...chat.files, [GATEWAY]: () => ({ default: class { receive() { } } }) } });
    check("missing", [gone.state("gateway.rewrite"), gone.state("gateway.events")], ["missing", "missing"]);
}
{   // ---- the rules by themselves ----
    const own = [image({ flags: 4 })];
    check("a file that Discord didn't send isn't there", media("attachments", [image({ id: "9", url: "https://evil" })], own, SENT), undefined);
    check("the address of a file stays", media("attachments", [image({ url: "https://evil", flags: 8 })], own, SENT), [image({ flags: 12 })]);
    check("unmarked again", media("attachments", [image()], [image({ flags: 12 })], SENT), [image({ flags: 4 })]);
    check("no button is made up", [media("components", [{ type: 2, custom_id: "x" }], [], SENT), media("components", [{ custom_id: "x" }], [{ custom_id: "own" }], SENT)], [undefined, [{ custom_id: "own" }]]);
    check("a preview's picture only over https", media("embeds", [{ title: "t", thumbnail: { url: "http://x" } }], [video()], SENT)[0].thumbnail.url, "https://i.ytimg.com/x.jpg");
    check("another number of previews isn't used", media("embeds", [{}, {}], [video()], SENT), undefined);
    check("what isn't a list", [MEDIA.map(f => media(f, { length: 0 }, own, SENT)), media("embeds", [null], [video()], SENT), snapshots([], [{ message: {} }], SENT), snapshots("x", [], SENT)], [[undefined, undefined, undefined, undefined], undefined, undefined, undefined]);
    check("a forwarded text stays", snapshots([{ message: { content: "other", embeds: [] } }], [{ message: { content: "own", embeds: [1] } }], SENT), [{ message: { content: "own", embeds: [] } }]);
    check("high marks survive", rewritten("MESSAGE_CREATE", { author: { public_flags: 2 ** 40 + SPAMMER } }, { author: { public_flags: 0 } }).author.public_flags, 2 ** 40);
    check("no field is added", rewritten("MESSAGE_CREATE", { id: "1" }, { attachments: [], embeds: [], author: { public_flags: 0 }, flags: 64 }), { id: "1" });
    check("a list by name only", [rewritten("MESSAGE_UPDATE", { flags: 0 }, { flags: SILENT }), rewritten("MESSAGE_CREATE", {}, null), rewritten("MESSAGE_CREATE", {}, "x")], [{ flags: 0 }, {}, {}]);
    ok("Discord's names", SHOWN.sticker_items === "stickerItems");
}
{   // ---- the runtime's half alone, as Discord's Phoenix client uses it ----
    const p = await startPhone({ client: ["gateway.rewrite"], plugins: ["iLoveSpam"], system: others("gateway") });
    p.client.state("gateway.rewrite", "yes");
    const N = globalThis.__native, told = () => p.sent.filter(s => s[0] === "gateway.rewrite").at(-1).slice(1);
    await p.settle();
    check("what the plugins that are on ask for", told(), ["wanted", ["MESSAGE_CREATE", "MESSAGE_UPDATE"]]);
    p.setPlugin("iLoveSpam", false);
    await p.settle();
    check("nothing", told(), ["wanted", []]);
    const lines = p.log.length;
    N.gatewayWant("res:GET /gifs/search");
    N.gatewayWant("send:3");
    check("requests and what Discord sends aren't events", p.log.slice(lines).filter(l => l.includes("can't change")), []);
    const ask = (type, d) => p.client.from("gateway.rewrite", "change", type, JSON.stringify({ d }));
    const off = ["MESSAGE_CREATE", "MESSAGE_UPDATE", "GUILD_CREATE"].map(t => intercept(p, t, d => d.id === "1" ? null : { ...d, flags: SILENT, id: "9" }));
    check("left out, or only what can be changed", [ask("MESSAGE_CREATE", { id: "1" }), ask("MESSAGE_UPDATE", { id: "1" }), ask("GUILD_CREATE", { id: "1" }), ask("MESSAGE_CREATE", { id: "2" }), ask("MESSAGE_UPDATE", { id: "2" })], [{ drop: true }, {}, {}, { changes: { flags: SILENT } }, {}]);
    off.forEach(f => f());
}
{   // ---- each entry of the list is for a plugin that needs it ----
    const list = JSON.parse(readFileSync(new URL("../host/changes.json", import.meta.url), "utf8")), wrong = [];
    const { info } = await runtime([...new Set(Object.values(list).flatMap(events => Object.values(events).flatMap(fields => Object.values(fields).flat())))]);
    for (const [kind, events] of Object.entries(list)) for (const [type, fields] of Object.entries(events)) for (const [field, names] of Object.entries(fields)) for (const n of names) {
        const p = info.plugins.find(p => p.folder === n);
        const uses = p && [...p.needs.flat(), ...p.also];   // an answer goes into the chat where that works
        if (!p || p.leftOut || !uses.includes(`gateway.${kind}`) && !(kind === "inject" && type === "MESSAGE_CREATE" && uses.includes("answer"))) wrong.push(`${kind} ${type} ${field}: ${n}`);
    }
    check("the plugins' files agree", wrong, []);
}
done();
