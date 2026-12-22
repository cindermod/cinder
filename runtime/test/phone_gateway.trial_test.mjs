// What docs/gateway-trial.md asks for before gateway.inject and gateway.rewrite are switched on, as far as it can
// be tested without a phone: long runs, reconnects, broken plugins, huge events, memory, and the switch of a test build.
import v8 from "node:v8";
import vm from "node:vm";
import { startPhone } from "./phone.mjs";
import { CHANNEL, GATEWAY, makeChat, message, others, READY, user } from "./phone_messages.mjs";
import { check, done, ok } from "./harness.mjs";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc"), heap = () => { gc(); return process.memoryUsage().heapUsed / 1e6; };
const SPAMMER = 1 << 20;
const start = async (chat, options = {}) => {
    const p = await startPhone({ ...options, system: { ...others("gateway"), ...options.system }, discord: { ...chat.files, ...options.discord } });
    await chat.open(p);
    return p;
};
const intercept = (p, type, fn) => p.shim("@api/Gateway").addGatewayInterceptor(type, fn);
const words = (p, start) => p.reports.filter(r => r.startsWith(start));

{   // ---- order, over many events of every kind, with answers that come in any order ----
    const chat = makeChat(), p = await start(chat, { plugins: ["iLoveSpam"] }), s = chat.socket(p);
    const from = chat.order.length, sent = [];
    let seed = 7;
    const random = n => (seed = seed * 48271 % 2147483647) % n;
    // The runtime's answers go back in another order than the questions came.
    const link = globalThis.__link, send = link.send;
    let back = [];
    link.send = (...a) => a[2] === ":asked" ? void back.push(a) : send(...a);
    for (let i = 0; i < 3000; i++) {
        const type = ["MESSAGE_CREATE", "MESSAGE_CREATE", "MESSAGE_UPDATE", "TYPING_START", "PRESENCE_UPDATE", "MESSAGE_DELETE", "RESUMED"][random(7)];
        const d = type.startsWith("MESSAGE_") ? message({ author: user(30, { public_flags: i % 5 ? 0 : SPAMMER }), n: i }) : { n: i };
        sent.push([type, i]);
        s.receiveDispatch(d, type);
        if (!random(4)) {
            await p.settle();
            back.sort(() => random(3) - 1);
            for (const a of back.splice(0, random(back.length + 1))) send(...a);
        }
    }
    for (let i = 0; i < 4; i++) { await p.settle(); for (const a of back.splice(0)) send(...a); }
    link.send = send;
    await chat.rest(p);
    const got = chat.order.slice(from).map(([type, d]) => [type, d.n]);
    ok("3000 events arrive once each, in the order they came", JSON.stringify(got) === JSON.stringify(sent), `${got.length} of ${sent.length}`);
    check("and the spammers' mark is gone from every message", chat.order.slice(from).filter(([t, d]) => /CREATE|UPDATE/.test(t) && d.author?.public_flags).length, 0);
    ok("none was late", !words(p, "gateway-late").length && !words(p, "gateway-paused").length);
    ok("a run can be judged afterwards", ["gateway-asked-1000", "gateway-changed-100", "gateway-held-10"].every(w => p.reports.filter(r => r === w).length === 1), p.reports.join());
}
{   // ---- plugins that fail in every way ----
    const chat = makeChat(), p = await start(chat), s = chat.socket(p);
    const bad = [() => { throw Error("x"); }, () => { throw undefined; }, () => new Promise(() => { }), () => Promise.reject(Error("x")).catch(() => { }), () => 5, () => [], () => ({}), d => { d.self = d; return d; },
        d => { Object.freeze(d); d.content = "x"; return d; }, () => ({ get attachments() { throw Error("x"); } }), d => ({ ...d, author: null, attachments: "x", embeds: { length: 1 }, flags: "y", message_snapshots: [null] })];
    for (const [i, fn] of bad.entries()) {
        const off = intercept(p, "MESSAGE_CREATE", fn), m = message({ attachments: [{ id: "1", url: "https://x" }], embeds: [{ url: "https://y", title: "t" }] }), before = JSON.stringify(m), n = chat.order.length;
        await p.settle();
        s.receiveDispatch(m, "MESSAGE_CREATE");
        s.receiveDispatch({ after: i }, "TYPING_START");
        await chat.rest(p);
        check(`broken plugin ${i + 1}: Discord gets the original, and what follows`, chat.order.slice(n).map(e => JSON.stringify(e[1])), [before, `{"after":${i}}`]);
        off();
    }
}
{   // ---- the connection ends, comes back and goes on ----
    const chat = makeChat(), p = await start(chat, { plugins: ["iLoveSpam"] }), s = chat.socket(p);
    const spam = n => message({ author: user(30, { public_flags: SPAMMER }), n }), tail = n => chat.order.slice(n).map(([t, d]) => d.n ?? t);
    // A resume: the same dispatcher, first what was missed, then RESUMED.
    let n = chat.order.length;
    for (const i of [1, 2, 3]) s.receiveDispatch(spam(i), "MESSAGE_CREATE");
    s.receiveDispatch({}, "RESUMED");
    s.receiveDispatch(spam(4), "MESSAGE_CREATE");
    await chat.rest(p);
    check("resumed: what was missed, RESUMED, what is new", tail(n), [1, 2, 3, "RESUMED", 4]);
    // It ends while messages wait, twenty times, and starts anew each time.
    for (let round = 0; round < 20; round++) {
        n = chat.order.length;
        for (let i = 0; i < 5; i++) s.receiveDispatch(spam(i), "MESSAGE_CREATE");
        if (round % 2) await p.settle();
        const passed = chat.order.length - n;
        s.clear();
        s.receiveDispatch(READY(), "READY");
        s.receiveDispatch(spam(9), "MESSAGE_CREATE");
        await chat.rest(p);
        if (JSON.stringify(tail(n + passed)) !== '["READY",9]') { check(`new session ${round}`, tail(n + passed), ["READY", 9]); break; }
    }
    check("a new session twenty times: nothing of the old one comes after its READY", tail(n).slice(-2), ["READY", 9]);
    // Discord starts its engine again while messages wait.
    s.receiveDispatch(spam(1), "MESSAGE_CREATE");
    const again = makeChat();
    p.discord = p.startDiscord(again.files);
    await p.settle();
    const fresh = new (p.discord.r(GATEWAY).default)(), m = spam(2);
    fresh.receiveDispatch(READY(), "READY");
    fresh.receiveDispatch(m, "MESSAGE_CREATE");
    await again.rest(p);
    check("a new engine: it works there, and nothing of the old one arrives", [again.order.map(([t, d]) => d.n ?? t), again.order.at(-1)[1].author.public_flags], [["READY", 2], 0]);
}
{   // ---- huge events ----
    const chat = makeChat(), p = await start(chat, { plugins: ["iLoveSpam"] }), s = chat.socket(p);
    const huge = message({ content: "x".repeat(600000), author: user(30, { public_flags: SPAMMER }) }), n = chat.order.length;
    s.receiveDispatch(huge, "MESSAGE_CREATE");
    s.receiveDispatch({ after: 1 }, "TYPING_START");
    await chat.rest(p);
    ok("a message no Discord sends goes on without the plugins, in order", chat.order[n][1] === huge && chat.order[n + 1][1].after === 1 && words(p, "gateway-big").length === 1);
    // A big server behind a message that waits: 20 MB.
    const server = { id: "200000000000000002", name: "Big", roles: [], channels: Array.from({ length: 500 }, (_, i) => ({ id: String(700000000000000000n + BigInt(i)), type: 0, name: `c${i}`, position: i })), members: Array.from({ length: 20000 }, (_, i) => ({ user: { id: String(800000000000000000n + BigInt(i)), username: "u".repeat(30) }, roles: [], bio: "b".repeat(900) })) };
    ok("the server is big", JSON.stringify(server).length > 19e6);
    const spam = message({ author: user(30, { public_flags: SPAMMER }) });
    s.receiveDispatch(spam, "MESSAGE_CREATE");
    s.receiveDispatch(server, "GUILD_CREATE");
    await chat.rest(p);
    ok("a big server behind it is Discord's own object, right after it", chat.order.at(-1)[1] === server && chat.order.at(-2)[1].id === spam.id && chat.order.at(-2)[1].author.public_flags === 0);
}
{   // ---- memory over time ----
    const chat = makeChat(), p = await start(chat, { plugins: ["iLoveSpam", "hideMedia"], settings: {} }), s = chat.socket(p);
    const off = intercept(p, "MESSAGE_CREATE", d => ({ ...d, attachments: [] }));   // each is kept, to show it again
    await p.settle();
    let i = 0;
    const run = async count => {
        for (const end = i + count; i < end; i++) {
            // 50 chats, so that no store grows only because one chat does.
            s.receiveDispatch(message({ channel_id: String(300000000000000000n + BigInt(i % 50)), content: "text ".repeat(100), attachments: [{ id: String(i + 1), url: "https://x/" + "y".repeat(300) }], author: user(30, { public_flags: SPAMMER }) }), "MESSAGE_CREATE");
            if (i % 50 === 49) { await chat.rest(p); chat.order.length = chat.actions.length = chat.truncated.length = 0; }
        }
        // Discord keeps the last messages of a chat; this copy of it would keep them all.
        const lists = p.discord.r("lib/ChannelMessages.tsx").default;
        for (const id of Object.keys(lists._all)) lists.commit(lists.get(id).with([]));
        return heap();
    };
    await run(5000);
    const early = await run(5000), late = await run(20000);
    ok("20000 messages later it hasn't grown", late - early < 8, `${early.toFixed(1)} MB, then ${late.toFixed(1)} MB`);
    check("all were asked about, none was late", [words(p, "gateway-asked-10000").length, words(p, "gateway-late").length], [1, 0]);
    off();
}
{   // ---- the switch of a test build ----
    const plugins = ["previewMessage", "validUser", "iLoveSpam", "silentTyping"], names = ["PreviewMessage", "ValidUser", "iLoveSpam", "SilentTyping"];
    const always = ["PreviewMessage", "SilentTyping"];   // what they answer comes in a note otherwise (phone_answer_test.mjs)
    const on = async (trial, without) => { const chat = makeChat(), p = await start(chat, { plugins, trial, without }); await chat.receive(p, "MESSAGE_CREATE", message()); return { chat, p, runs: names.filter(n => p.status(n).started) }; };
    check("nothing is tried: as it ships", (await on(undefined, ["gateway.inject", "gateway.rewrite"])).runs, always);
    const { chat, p, runs } = await on({ "gateway.inject": ["PreviewMessage"] }, ["gateway.rewrite"]);
    check("inject, for one plugin", [runs, p.status("ValidUser").missing], [always, ["gateway.inject"]]);
    const command = async text => { const n = chat.list(p).length; p.C.runCommand(text, CHANNEL); for (let i = 0; i < 4; i++) await chat.rest(p); return chat.list(p).length - n; };
    check("only that one shows messages", [await command("/preview hello"), await command("/silenttype value:true")], [1, 0]);
    check("rewrite, for one plugin", (await on({ "gateway.rewrite": ["iLoveSpam"] }, ["gateway.inject"])).runs, ["PreviewMessage", "iLoveSpam", "SilentTyping"]);
}
done();
