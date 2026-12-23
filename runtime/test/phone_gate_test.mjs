// "A plugin that says on is on": what SilentTyping, NoTrack and AnonymiseFileNames protect never leaves the phone while the
// user has them on, whatever of Cinder is missing, broken or late (react-native/always/gate.js, lib/http.js).
import { startPhone } from "./phone.mjs";
import { makeDiscord } from "./phone_discord.mjs";
import { api, http, PATH, placed, uploader } from "./phone_http.mjs";
import { mayShip, protects } from "../host/build.mjs";
import { check, done, ok } from "./harness.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ACTIONS = "actions/MessageActionCreators.tsx", CHAT = "modules/chat_input/native/ChatInput.tsx";
const PROTECTORS = ["silentTyping", "noTrack", "anonymiseFileNames"], NAMES = ["SilentTyping", "NoTrack", "AnonymiseFileNames"];
const MINE = "Anna passport.png", LEAK = /anna.?passport/i;
const spin = async (p, n = 16) => { for (let i = 0; i < n; i++) { await p.settle(); await new Promise(r => setImmediate(r)); } };

async function begin({ upload = {}, plugins = PROTECTORS, settings, files = {}, ...options } = {}) {
    const server = api(s => { const r = placed(s); return server.reply && /attachments$/.test(s.url) ? server.reply(r) : r; }), up = uploader(upload), d = makeDiscord();
    const p = await startPhone({ plugins, known: PROTECTORS, settings: { SilentTyping: { isEnabled: true }, ...settings }, ...options,
        discord: { ...d.files, ...server.modules, ...up.modules, [CHAT]: [() => ({ chatInputHandleSendText() { } }), [ACTIONS]], ...files } });
    // Whatever is asked for: until it is over. ms: the time that passes for what waits.
    const end = async (promise, ms = 5000) => {
        let out = "waits";
        Promise.resolve(promise).then(r => { out = r?.status ?? "done"; }, e => { out = e.status ?? String(e); });
        await spin(p);
        if (out === "waits") { p.discord.fire(ms); await spin(p); }
        return out;
    };
    const post = (url, body, ms) => end(http(p).post({ url, body }), ms);
    const actions = () => p.discord.r(ACTIONS).default;
    return {
        p, d, up, server, post, end,
        typing: () => post("/channels/1/typing"),
        track: () => post("/science", { token: "t", events: [{ type: "app_opened", properties: { client_session_id: "x" } }] }),
        metrics: () => post("/metrics/v2", { metrics: [{ name: "x" }] }),
        file: async (file = up.file(MINE), content = "look", more) => { await end(up.choose("1", file)); return end(actions().sendMessage("1", { content }, true, { attachmentsToUpload: [file], ...more })); },
        text: content => end(actions().sendMessage("1", { content }, true, {})),
        edit: content => end(actions().editMessage("1", "5", { content })),
        // The user's answer to the question that is open.
        answer: async text => { d.alerts.at(-1).buttons.find(x => x.text === text).onPress(); await spin(p, 40); },
        // What got out that shouldn't have.
        leaks: () => server.sent.flatMap(s => [
            ...LEAK.test(JSON.stringify([s.url, s.body]) ?? "") ? [`name in ${s.url}`] : [], ...s.url.endsWith("/typing") ? ["typing"] : [],
            ...s.url === "/science" && s.body.events?.length ? ["tracking"] : [], ...s.url === "/metrics/v2" && s.body.metrics?.length ? ["metrics"] : []]),
        contents: () => server.sent.filter(s => /messages(\/5)?$/.test(s.url)).map(s => s.body.content),
        names: () => server.sent.flatMap(s => s.body?.attachments ?? s.body?.message?.attachments ?? s.body?.data?.attachments ?? []).map(a => a.filename),
    };
}
const everything = async b => { await b.typing(); await b.track(); await b.metrics(); await b.file(); await b.text("only text"); await b.edit("an edit"); };
const NONE = [[], ["only text", "an edit"]];
const state = b => [b.leaks(), b.contents().filter(c => c !== "look")];

{   // ---- all of it works: nothing gets out, and what the user does arrives ----
    const b = await begin();
    await everything(b);
    check("nothing gets out", state(b), NONE);
    check("the message with its file arrives", [b.contents().includes("look"), b.names().length, b.d.alerts], [true, 1, []]);
}
{   // ---- 1. parts of Cinder are left out, for example after a crash ----
    const HTTP = ["http.block", "http.url", "http.request", "http.response"];
    for (const without of [["http.block"], ["http.request"], ["message.send"], ["http.block", "message.send"], ["http.request", "message.send"], HTTP, [...HTTP, "message.send"]]) {
        const b = await begin({ without }), what = `without ${without.join(", ")}`;
        await everything(b);
        check(`${what}: nothing gets out, a text and an edit do`, state(b), NONE);
        const needed = without.includes("http.request");
        check(`${what}: ${needed ? "the user is told why the file wasn't sent" : "the file is sent, under another name"}`,
            [b.d.alerts.map(a => [a.title, /AnonymiseFileNames is on and protects file names, but a part of Cinder/.test(a.text), a.buttons.map(x => x.text)]), b.names().length],
            needed ? [[["Not sent yet", true, ["Try again", "Send anyway", "Not now"]]], 0] : [[], 1]);
        // The way out.
        for (const name of NAMES) b.p.setPlugin(name, false);
        await spin(b.p);
        b.server.sent.length = 0;
        await b.typing();
        await b.file(b.up.file(MINE), "now");
        check(`${what}: once they are off, everything goes out`, [b.leaks().sort(), b.contents()], [["name in /channels/1/attachments", "name in /channels/1/messages", "typing"], ["now"]]);
    }
}
{   // ---- 2. on for the user, but it doesn't run ----
    // The runtime has said what runs, and these plugins aren't in it.
    const on = name => name === "Cinder" || NAMES.includes(name);
    const b = await begin({ plugins: [], bridge: { isOn: on } });
    await everything(b);
    check("on, and never started: nothing gets out", state(b), NONE);
    check("the user is told", b.d.alerts.map(a => /but it isn't running/.test(a.text)), [true]);
    // Switched on a moment ago.
    const c = await begin({ plugins: [] });
    await c.typing();
    check("off", c.leaks(), ["typing"]);
    c.server.sent.length = 0;
    const late = await begin({ plugins: PROTECTORS });
    for (const name of NAMES) late.p.setPlugin(name, false);
    await spin(late.p);
    for (const name of NAMES) late.p.setPlugin(name, true);
    const typing = http(late.p).post({ url: "/channels/1/typing" }), file = late.file();   // before anything has settled
    check("switched on just now: the first one is protected, and nobody is asked", [await late.end(typing), await file, late.leaks(), late.names().length, late.d.alerts], [204, 200, [], 1, []]);
    // Off after a crash, and again.
    const crashed = await begin({ crashed: NAMES });
    await everything(crashed);
    check("off after a crash: nothing gets out", state(crashed), NONE);
    const { buttons } = crashed.d.alerts[0];
    check("the dialog", buttons.map(x => x.text), ["Try again", "Send anyway", "Switch it off", "Not now"]);
    await crashed.answer("Try again");
    check("tried again: it goes out by itself, under another name", [crashed.contents().includes("look"), crashed.names().length, crashed.leaks()], [true, 1, []]);
    // The runtime dies in between.
    const dead = await begin();
    dead.p.host.from = () => { throw Error("dead"); };
    await everything(dead);
    check("the runtime dies: nothing gets out, a text and an edit do", state(dead), NONE);
    const gone = await begin();
    gone.p.host.from = () => undefined;
    await everything(gone);
    check("or never answers", state(gone), NONE);
}
{   // ---- the user's answers ----
    const states = { "a part is missing": { without: ["http.request"] }, "off after a crash": { crashed: NAMES }, "it never started": { plugins: [], bridge: { isOn: name => name === "Cinder" || NAMES.includes(name) } } };
    for (const [what, options] of Object.entries(states)) {
        const b = await begin(options), next = b.up.file("Anna passport 2.png");
        await b.file(b.up.file(MINE), "omw :)");
        check(`${what}: one question`, [b.d.alerts.length, b.leaks()], [1, []]);
        await b.answer("Send anyway");
        check(`${what}: "Send anyway" sends this one, as it was typed, without a second question`, [b.contents(), b.names(), b.d.alerts.length], [["omw :)"], [MINE], 1]);
        // The next one is another matter.
        b.server.sent.length = 0;
        check(`${what}: another file of the same name isn't covered by it`, [await b.end(b.up.upload("1", b.up.file(MINE))), b.leaks(), b.d.alerts.length], ["waits", [], 2]);
        await b.answer("Not now");
        b.d.alerts.pop();
        await b.file(next, "next");
        check(`${what}: the next one waits again`, [b.leaks(), b.d.alerts.length], [[], 2]);
        await b.answer("Not now");
        check(`${what}: "Not now" sends nothing`, b.server.sent.filter(s => s.body?.content === "next" || s.body?.files), []);
        // Uploaded as soon as it is chosen: that is what waits then.
        const e = await begin({ ...options, upload: { early: true } }), file = e.up.file(MINE);
        await e.end(e.up.choose("1", file));
        check(`${what}, uploaded when chosen: asked at once`, [e.d.alerts.length, e.server.sent], [1, []]);
        await e.answer("Send anyway");
        await e.file(file, "omw :)");
        check(`${what}, uploaded when chosen: the answer counts for its message too`, [e.contents(), e.names(), e.d.alerts.length], [["omw :)"], [MINE], 1]);
    }
    const b = await begin({ crashed: NAMES });
    await b.file();
    await b.answer("Switch it off");
    check("switched off: it goes out as it is", [b.contents(), b.names()], [["look"], [MINE]]);
    // The runtime comes back in between.
    const c = await begin(), from = c.p.host.from;
    c.p.host.from = () => undefined;
    await c.file();
    check("no answer: it waits", [c.contents(), c.d.alerts.length], [[], 1]);
    c.p.host.from = from;
    await c.answer("Try again");
    check("then it goes out, protected", [c.contents(), c.leaks()], [["look"], []]);
}
{   // ---- an answer that proves nothing: the plugin was never asked ----
    const b = await begin();
    for (const p of b.p.C.plugins) if (NAMES.includes(p.name)) { p.httpBlock = undefined; p.httpRequest = undefined; }
    await everything(b);
    check("the runtime answers, but nobody asked the plugins", state(b), NONE);
    const c = await begin(), http = c.p.C.http;
    c.p.C.http = (key, ...a) => { c.p.C.saw().length; return key.startsWith("res:") ? http(key, ...a) : ""; };
    await everything(c);
    check("nor when the core loses it", state(c), NONE);
    // A plugin that has seen it, and leaves it alone, is no reason to wait.
    const left = await begin({ settings: { AnonymiseFileNames: { anonymiseByDefault: false }, SilentTyping: { isEnabled: false } } });
    await left.file();
    await left.typing();
    check("a plugin that wants it to go out", [left.names(), left.d.alerts, left.leaks().includes("typing")], [[MINE], [], true]);
}
{   // ---- places without ids, and in another order ----
    for (const [what, change] of [["no ids, the other way round", l => l.map(({ upload_filename }) => ({ upload_filename })).reverse()], ["other ids", l => l.map((x, i) => ({ ...x, id: 90 + i })).reverse()]]) {
        const b = await begin();
        const files = ["Anna passport.png", "Anna passport.pdf"].map((filename, i) => ({ id: String(i), filename }));
        const HTTP = b.p.discord.r(PATH);
        b.server.reply = r => ({ ...r, body: { attachments: change(r.body.attachments) } });
        let places;
        await b.end(HTTP.HTTP.post({ url: "/channels/1/attachments", body: { files } }).then(r => { places = r.body.attachments; }));
        await b.post("/channels/1/messages", { content: "x", attachments: places.map((x, i) => ({ id: String(i), filename: MINE, uploaded_filename: x.upload_filename })) });
        check(`${what}: each file has the name of its place`, [b.names().map((n, i) => places[i].upload_filename.endsWith(n)), b.leaks()], [[true, true], []]);
    }
}
{   // ---- requests that a plugin makes itself ----
    const rest = b => b.p.C.runAs("Uploads", () => b.p.shim("@webpack/common").RestAPI);
    const b = await begin(), files = [{ id: "0", filename: MINE, file_size: 5 }];
    let place;
    check("a plugin's own upload: it goes", await b.end(rest(b).post({ url: "/channels/1/attachments", body: { files } }).then(r => { place = r.body.attachments[0].upload_filename; return r; })), 200);
    check("under another name", [b.leaks(), b.server.sent.length], [[], 1]);
    check("and its message says the same", [await b.end(rest(b).post({ url: "/channels/1/messages", body: { content: "x", attachments: [{ id: "0", filename: MINE, uploaded_filename: place }] } })), b.leaks(), b.names()], [200, [], [b.server.sent[0].body.files[0].filename]]);
    const c = await begin({ crashed: ["AnonymiseFileNames"] });
    check("the plugin that protects names is off after a crash: the user is asked", [await c.end(rest(c).post({ url: "/channels/1/attachments", body: { files } })), c.leaks(), c.d.alerts.length], ["waits", [], 1]);
    const d = await begin();
    check("one without files goes as it is", [await d.end(rest(d).post({ url: "/channels/1/messages", body: { content: "from a plugin" } })), d.p.reports.filter(r => /held|blocked|name-set/.test(r))], [200, []]);
}
{   // ---- other forms of the same ----
    const forms = {
        "a list of files at another address": ["/channels/1/other", { files: [{ filename: MINE }] }],
        "attachments that are no list": ["/channels/1/messages", { attachments: { 0: { id: "0", filename: MINE } } }],
        "one attachment": ["/channels/1/messages", { attachments: { id: "0", filename: MINE } }],
        "an upload whose body is text": ["/channels/1/attachments", JSON.stringify({ files: [{ id: "0", filename: MINE }] })],
    };
    for (const [what, [url, body]] of Object.entries(forms)) { const b = await begin(); check(`${what}: waits`, [await b.post(url, body), b.leaks(), b.d.alerts.length], ["waits", [], 1]); }
    const { pathOf, routeOf } = await import("../host/routes.mjs");
    check("one address, however it is written", [...new Set(["/channels/1/typing", "/channels/1/typing/", "//channels//1/typing", "/api/v9/channels/1/typing", "https://discord.com/api/v10/channels/1/typing", "HTTPS://CANARY.discord.com/api/channels/1/typing#x", "/channels/1/%74yping?a=1"].map(u => routeOf(pathOf(u))))], ["/channels/:id/typing"]);
    check("another host's is no route of ours", ["https://example.com/channels/1/typing", "https://discord.com.example.com/science"].map(pathOf), ["https://example.com/channels/1/typing", "https://discord.com.example.com/science"]);
    check("what a name in it needs stays", pathOf("/channels/1/messages/2/reactions/%F0%9F%91%8D/@me?type=0&x=%2F"), "/channels/1/messages/2/reactions/%F0%9F%91%8D/@me?type=0&x=%2F");
}
{   // ---- "Send anyway" belongs to the file, not to its name ----
    const b = await begin({ crashed: NAMES }), file = b.up.file(MINE), HTTP = http(b.p);
    await b.file(file, "look");
    const press = b.d.alerts.at(-1).buttons.find(x => x.text === "Send anyway");
    // Right after the answer, before the file's own upload: another one with the same name.
    press.onPress();
    const other = HTTP.post({ url: "/channels/1/attachments", body: { files: [{ filename: MINE, id: "0" }] } });
    other.catch(() => { });
    await spin(b.p, 40);
    check("the message goes with its file, another file of the same name waits", [b.contents(), b.server.sent.filter(s => /attachments$/.test(s.url)).length, b.d.alerts.length], [["look"], 1, 2]);
    check("the file is an ordinary one again", Object.getOwnPropertyDescriptor(file, "filename"), { value: MINE, writable: true, enumerable: true, configurable: true });
    // Converted while it uploads.
    const c = await begin({ crashed: NAMES });
    await c.file(c.up.file("Anna passport.HEIC", { converted: "Anna passport.jpg" }), "look");
    await c.answer("Send anyway");
    check("a converted picture: one question", [c.contents(), c.names(), c.d.alerts.length], [["look"], ["Anna passport.jpg"], 1]);
    // The plugin is switched off in between.
    const e = await begin({ crashed: NAMES });
    await e.file(e.up.file(MINE), "look");
    e.p.setPlugin("AnonymiseFileNames", false);
    await e.answer("Send anyway");
    check("switched off meanwhile: it goes, with its own name", [e.contents(), e.names()], [["look"], [MINE]]);
}
{   // ---- nothing is put into a name, so nothing can get out: whoever reads it, and however a request is made ----
    const { endPass, hasPass, pass, settle, uploaded } = await import("../host/react-native/lib/filenames.js");
    const PLAIN = /^[ -~]*$/, names = ["holiday-anna.png", "letter.pdf"];
    const open = () => { endPass(); const files = names.map((filename, i) => ({ filename, currentSize: i + 1 })); pass(files); return files; };
    const moment = async n => { for (let i = 0; i < n; i++) await null; };
    // Every way to look at a file while its pass is open: the uploader, Discord's events, a draft that is saved, a label.
    const readers = {
        "a request": f => ({ files: f.map((x, i) => ({ filename: x.filename, id: i })) }),
        "a request as text": f => JSON.stringify({ files: f.map((x, i) => ({ filename: x.filename, id: i })) }),
        "two names in one text": f => ({ note: `files: ${f[0].filename}, ${f[1].filename}` }),
        "nested ten levels deep": f => { let deep = { filename: f[0].filename }; for (let i = 0; i < 10; i++) deep = { x: deep }; return deep; },
        "a request with a field that can't be read": f => { const bad = { files: [{ filename: f[0].filename }] }; Object.defineProperty(bad, "odd", { get() { throw new Error("x"); } }); return bad; },
        "the file itself, saved as a draft": f => JSON.parse(JSON.stringify(f)),
        "a copy of the file": f => f.map(x => ({ ...x })),
        "a name in an address": f => `https://storage/${encodeURIComponent(f[0].filename)}`,
        "a name Discord makes of it": f => f.map(x => x.filename.replace(/\.[^.]+$/, ".jpg")),
    };
    for (const [what, look] of Object.entries(readers)) {
        const text = JSON.stringify(look(open()));
        ok(`${what}: only the file's own name`, PLAIN.test(text) && !/\\u|%E2/i.test(text), text);
    }
    const asks = f => ({ files: f.map((x, i) => ({ filename: x.filename, file_size: x.currentSize, id: String(i) })) });
    let f = open();
    check("both files in one request", [hasPass(asks(f)), hasPass(asks(f))], [true, false]);
    f = open();
    check("the same as text", hasPass(JSON.stringify(asks(f))), true);
    // Its place is remembered too, or the message would ask a second time.
    uploaded(JSON.stringify(asks(open())), { attachments: names.map((n, i) => ({ id: String(i), upload_filename: `text/${n}` })) });
    check("and its message knows the files", settle({ body: { attachments: names.map((n, i) => ({ id: String(i), filename: "x", uploaded_filename: `text/${n}` })) } }).body?.attachments.map(a => a.filename), names);
    f = open();
    check("one after the other", f.map(x => hasPass(asks([x]))), [true, true]);
    f = open();
    f[0].filename = "holiday-anna.jpg";
    check("named anew by Discord", hasPass(asks([f[0]])), true);
    f = open();
    const later = asks([f[0]]);
    await moment(2);
    check("after a step or two of Discord's own", hasPass(later), true);
    f = open();
    const late = asks([f[0]]);
    await moment(40);
    check("the name was read long ago: asked again", hasPass(late), false);
    f = open();
    check("another file of the same name, while nobody reads this one", hasPass({ files: [{ filename: names[0], id: "0" }] }), false);
    f = open();
    check("one of another size, in the same moment", [f[0].filename, hasPass({ files: [{ filename: names[0], file_size: 99, id: "0" }] })], [names[0], false]);
    f = open();
    check("with a file that has no pass", hasPass({ files: [...asks(f).files, { filename: "other.png" }] }), false);
    f = open();
    const other = [{ filename: "b.png", currentSize: 9 }], mine = pass(f), two = pass(other);
    check("another message's pass leaves this one alone", [hasPass(asks([f[0]])), hasPass(asks(other)), hasPass(asks([f[1]]))], [true, true, true]);
    f = open();
    const first = pass(f, "1"), second = pass(other, "2");
    check("only in its own chat", [hasPass(asks([f[0]]), "2"), hasPass(asks(other), "1"), hasPass(asks([f[0]]), "1"), hasPass(asks(other), "2")], [false, false, true, true]);
    f = open();
    const over = pass(f, "1"), open2 = pass(other, "2");
    endPass(over);
    check("over with its own message, and only that", [hasPass(asks(f), "1"), hasPass(asks(other), "2")], [false, true]);
    f = open();
    pass([f[0]]); pass([f[1]]);
    check("two messages' files in one request: no pass", hasPass(asks(f)), false);
    for (const status of ["CANCELED", "REMOVED_FROM_MSG_DRAFT"]) { f = open(); f[0].status = status; check(`an upload that is ${status}`, hasPass(asks([f[0]])), false); }
    let threw = false;
    f = open();
    try { hasPass({ get files() { throw Error("x"); } }); } catch (e) { threw = true; }
    check("a request that can't be read has none", [threw, hasPass(asks(f))], [true, true]);
    f = open();
    endPass();
    check("afterwards each file is as it was", f.map(x => Object.getOwnPropertyDescriptor(x, "filename").value), names);
}
{   // ---- whatever a request carries is looked at to its end, or it waits ----
    const file = more => ({ id: "0", filename: MINE, ...more }), deep = n => { let v = { attachments: [file()] }; for (let i = 0; i < n; i++) v = { x: v }; return v; };
    const known = async b => { let place; await b.end(http(b.p).post({ url: "/channels/1/attachments", body: { files: [{ id: "0", filename: MINE, file_size: 1 }] } }).then(r => { place = r.body.attachments[0].upload_filename; })); b.server.sent.length = 0; return place; };
    const waits = {
        "files beside the body": { body: { content: "x" }, attachments: [{ name: "files[0]", file: { uri: "file:///x" }, filename: MINE }] },
        "files without a body": { attachments: [{ name: "file", file: {}, filename: MINE }] },
        "a field with a message": { fields: [{ name: "payload_json", value: JSON.stringify({ attachments: [file()] }) }] },
        "a file somewhere else in the request": { body: { content: "x" }, extra: { list: [file()] } },
        "a form with only a text": { body: { _parts: [["payload_json", JSON.stringify({ attachments: [file()] })]] } },
        "JSON in JSON": { body: { payload_json: JSON.stringify({ attachments: [file()] }) } },
        "a hundred levels deep": { body: deep(100) },
        "deeper than anybody can look": { body: deep(100000) },
        "bytes": { body: new TextEncoder().encode(JSON.stringify({ attachments: [file()] })) },
        "bytes that are no JSON": { body: new Uint8Array([8, 1, 18, 4]) },
        "a mark in front": { body: `\ufeff${JSON.stringify({ attachments: [file()] })}` },
        "a text object": { body: new String(JSON.stringify({ attachments: [file()] })) },
        "JSON that is cut off": { body: `{"attachments":[{"filename":"${MINE}"` },
        "toJSON": { body: { toJSON: () => ({ attachments: [file()] }) } },
        "a new file with a long id": { body: { attachments: [file({ id: "123456789012345678" })] } },
        "a system's form": { body: { append() { }, getAll() { } } },
        "a map": { body: { attachments: new Map([["0", file()]]) } },
        "a circle": (() => { const body = { content: "x" }; body.me = body; return { body }; })(),
        "a link to a file nobody knows": { body: { embeds: [{ image: { url: `attachment://${MINE}` } }] } },
    };
    for (const [what, more] of Object.entries(waits)) {
        const b = await begin();
        check(`${what}: waits`, [await b.end(http(b.p).post({ url: "/channels/1/messages", ...more })), b.server.sent.length, b.d.alerts.length], ["waits", 0, 1]);
    }
    // The same forms with a file that has its name: they go.
    for (const [what, make] of Object.entries({
        "an ordinary message": f => ({ body: { content: "x", attachments: [f] } }), "a hundred levels deep": f => { let v = { attachments: [f] }; for (let i = 0; i < 100; i++) v = { x: v }; return { body: v }; },
        "JSON in JSON": f => ({ body: { payload_json: JSON.stringify({ attachments: [f] }) } }), "toJSON": f => ({ body: { toJSON: () => ({ attachments: [f] }) } }), "text": f => ({ body: JSON.stringify({ attachments: [f] }) }),
    })) {
        const b = await begin(), place = await known(b);
        check(`${what}, with a file that has its name: goes`, [await b.end(http(b.p).post({ url: "/channels/1/messages", ...make({ id: "0", filename: MINE, uploaded_filename: place }) })), LEAK.test(JSON.stringify(b.server.sent[0]?.body)), b.d.alerts.length], [200, false, 0]);
    }
    // What the user writes is no request, whatever it looks like, and nothing else that is ordinary waits.
    const text = JSON.stringify({ attachments: [file()] });
    for (const [what, more] of Object.entries({ "a message about JSON": { body: { content: text } }, "a command's text": { body: { data: { options: [{ name: "x", value: text }] } } }, "no body": {}, "fields without a file": { fields: [{ name: "a", value: "1" }, { name: "payload_json", value: JSON.stringify({ content: "x" }) }] }, "a plain text": { body: "attachments are nice" },
        "a date, a number": { body: { at: new Date(0), n: new Number(5) } }, "Discord's other options": { body: { content: "x" }, headers: { a: "b" }, signal: new AbortController().signal, retries: 3, onRequestCreated() { } } })) {
        const b = await begin();
        check(`${what}: goes`, [await b.end(http(b.p).post({ url: "/channels/1/messages", ...more })), b.server.sent.length, b.d.alerts.length], [200, 1, 0]);
        if (more.body?.content === text) check("and isn't changed", b.server.sent[0].body.content, text);
    }
    const u = await begin();
    check("an upload with a file beside it: waits", [await u.end(http(u.p).post({ url: "/channels/1/attachments", body: { files: [] }, attachments: [{ file: {}, filename: MINE }] })), u.server.sent.length], ["waits", 0]);
}
{   // ---- a question is about one message ----
    const b = await begin({ crashed: NAMES }), up = filename => { const r = http(b.p).post({ url: "/channels/1/attachments", body: { files: [{ filename, id: "0" }] } }); r.catch(() => { }); return r; };
    up(MINE); await spin(b.p); b.p.discord.fire(60000); up("Anna passport 2.png"); await spin(b.p);
    check("two uploads of one chat: two questions", [b.d.alerts.length, b.server.sent.length], [2, 0]);
    await b.answer("Send anyway");
    check("one answer sends one", b.server.sent.map(s => s.body.files[0].filename), ["Anna passport 2.png"]);
    // Of one message with several files there is one.
    const c = await begin({ crashed: NAMES }), files = [1, 2, 3].map(i => c.up.file(`Anna passport ${i}.png`));
    c.p.discord.r(ACTIONS).default.sendMessage("1", { content: "three" }, true, { attachmentsToUpload: files }); await spin(c.p);
    await c.answer("Send anyway"); await spin(c.p, 40);
    check("a message with three files: one question, and all go", [c.d.alerts.length, c.names()], [1, files.map(f => f.device)]);
}
{   // ---- what was allowed ends with its message, and with nothing else ----
    // Later, by the clock of Discord's engine.
    const hours = (n, b) => { const { Date: clock } = b.x.p.discord.ctx, now = clock.now.bind(clock); clock.now = () => now() + n * 3600000; return b.up(); };
    // How Discord's own function for a message goes on after the user's answer.
    const begun = async (how, more) => { const x = await begin({ crashed: NAMES, files: { [ACTIONS]: () => ({ default: { sendMessage: how, editMessage() { }, _sendMessage() { }, getSendMessageOptions() { } } }) }, ...more }), f = { filename: MINE, currentSize: 5 };
        x.p.discord.r(ACTIONS).default.sendMessage("1", { content: "x" }, true, { attachmentsToUpload: [f] })?.catch?.(() => { }); await spin(x.p); await x.answer("Send anyway"); return { x, f, up: (channel = "1") => { const r = http(x.p).post({ url: `/channels/${channel}/attachments`, body: { files: [{ filename: f.filename, file_size: 5, id: "0" }] } }); r.catch(() => { }); return x.end(r); } }; };
    const never = () => new Promise(() => { });
    let b = await begun(never);
    check("while it is on its way: goes", await b.up(), 200);
    b = await begun(never);
    check("a video that takes an hour to convert: goes", await hours(1, b), 200);
    b = await begun(never);
    check("nobody hears of it again: not for ever", await hours(3, b), "waits");
    b = await begun(never);
    check("the same file in another chat: waits", await b.up("9"), "waits");
    b = await begun(() => Promise.reject(Object.assign(Error("failed"), { status: 500 })));
    check("it has failed: waits", await b.up(), "waits");
    b = await begun(never); b.f.status = "CANCELED";
    check("it was cancelled: waits", await b.up(), "waits");
    // Two files, and the message goes with one of them: what was allowed for the other is over.
    {
        const x = await begin({ crashed: NAMES, files: { [ACTIONS]: () => ({ default: { sendMessage: never, editMessage() { }, _sendMessage() { }, getSendMessageOptions() { } } }) } }), two = [{ filename: MINE }, { filename: "Anna passport 2.png" }];
        x.p.discord.r(ACTIONS).default.sendMessage("1", { content: "x" }, true, { attachmentsToUpload: two })?.catch?.(() => { }); await spin(x.p); await x.answer("Send anyway");
        const ask = f => http(x.p).post({ url: "/channels/1/attachments", body: { files: [{ filename: f.filename, id: "0" }] } });
        let place; await x.end(ask(two[0]).then(r => { place = r.body.attachments[0].upload_filename; }));
        await x.end(http(x.p).post({ url: "/channels/1/messages", body: { content: "x", attachments: [{ id: "0", filename: MINE, uploaded_filename: place }] } }));
        const late = ask(two[1]); late.catch(() => { });
        check("it has gone with one of its two files: the other waits", [x.contents(), await x.end(late)], [["x"], "waits"]);
    }
    b = await begun(async () => { });
    check("Discord calls it sent and still uploads: goes", await b.up(), 200);
    b = await begun(async () => { });
    check("but not an hour later", await hours(1, b), "waits");
    b = await begun(never);
    b.x.p.discord.r(ACTIONS).default.sendMessage("1", { content: "again" }, true, { attachmentsToUpload: [b.f] }); await spin(b.x.p);
    check("sent anew: that is another message, with its own question", [b.x.d.alerts.length, await b.up()], [2, "waits"]);
    b = await begun(never);
    await b.x.end(http(b.x.p).post({ url: "/channels/2/messages", body: { content: "another chat" } }));
    b.x.p.discord.r(ACTIONS).default.sendMessage("2", { content: "photo" }, true, { attachmentsToUpload: [{ filename: "Anna passport 3.png" }] }); await spin(b.x.p); await b.x.answer("Send anyway");
    check("another chat's message and answer in between: goes", await b.up(), 200);
}
{   // ---- the same with the whole phone: a request that can't be read, while a pass is open ----
    const b = await begin({ crashed: NAMES }), file = b.up.file(MINE);
    await b.file(file, "look");
    b.d.alerts.at(-1).buttons.find(x => x.text === "Send anyway").onPress();
    const odd = { files: [{ filename: file.filename, id: "0" }], get other() { throw Error("no"); } }, n = b.server.sent.length;
    const waits = http(b.p).post({ url: "/channels/2/attachments", body: odd });
    waits.catch(() => { });
    check("doesn't leave by itself", [b.server.sent.length - n, b.p.discord.r(PATH) !== undefined], [0, true]);
}
{   // ---- a spoiler stays one ----
    const b = await begin(), secret = "SPOILER_Anna passport.png";
    await b.file(b.up.file(secret));
    check("marked, under another name", [b.names().map(n => /^SPOILER_[a-z0-9]{7}\.png$/.test(n)), b.leaks()], [[true], []]);
    const c = await begin(), f = c.up.file("Anna passport.HEIC", { converted: "Anna passport.jpg" });
    const { rename } = await import("../host/react-native/lib/filenames.js");
    rename(f, "abc.HEIC");
    f.filename = "SPOILER_abc.HEIC";
    const marked = f.filename;
    f.filename = "Anna passport.jpg";
    const converted = f.filename;
    f.filename = "abc.jpg";
    check("the user marks it, Discord converts it, the user takes the mark away", [marked, converted, f.filename], ["SPOILER_abc.HEIC", "SPOILER_abc.jpg", "abc.jpg"]);
}
{   // ---- what a plugin may say that it protects ----
    const make = more => ({ name: "X", protects: ["file names"], httpRequest: { "POST /channels/:id/attachments": () => { } }, ...more });
    const words = (what, plugin) => { try { return protects(plugin) && "fine"; } catch (e) { return e.message; } };
    check("one of the fixed words", words("", make()), "fine");
    for (const [what, more] of [["no list", { protects: "file names" }], ["an empty one", { protects: [] }], ["an unknown word", { protects: ["secrets"] }], ["one it does nothing for", { protects: ["file names", "typing"] }], ["changes texts and doesn't say so", { onBeforeMessageSend() { } }]])
        ok(`${what}: never ships`, /^X: protects /.test(words("", make(more))));
    const ships = words => { try { mayShip("X", words); return "ships"; } catch (e) { return e.message.split(".")[0]; } };
    check("texts can't be promised yet", [ships(), ships(["file names", "typing", "tracking", "activities"]), ships(["file names", "message text"])], ["ships", "ships", "X: protects \"message text\", which can't be promised yet"]);
}
{   // ---- a fault of ours while a request is looked at: it waits, or is stopped ----
    // Something of Cinder's own only watches these requests, and the first look at the body fails.
    const once = () => { let n = 0; return Object.defineProperty({ files: [{ id: "0", filename: MINE, file_size: 1 }] }, "x", { enumerable: true, get() { if (!n++) throw Error("odd"); return 1; } }); };
    const watched = async options => {
        const b = await begin(options), { addHttpInterceptor } = b.p.shim("@api/Http");
        for (const route of ["POST /channels/:id/attachments", "POST /channels/:id/typing"]) addHttpInterceptor("request", route, () => { });
        await spin(b.p);
        return b;
    };
    const b = await watched({ crashed: NAMES });
    check("the list of files waits, and the user is asked", [await b.end(http(b.p).post({ url: "/channels/1/attachments", body: once() })), b.server.sent, b.d.alerts.length], ["waits", [], 1]);
    check("typing is stopped", [await b.end(http(b.p).post({ url: "/channels/1/typing", body: once() })), b.leaks()], [204, []]);
    const c = await watched({ plugins: [] });
    check("nothing is on: they are Discord's own matter", [await c.end(http(c.p).post({ url: "/channels/1/attachments", body: once() })), await c.end(http(c.p).post({ url: "/channels/1/typing", body: once() })), c.d.alerts.length], [200, 200, 0]);
}
{   // ---- 3. Discord has renamed something ----
    const b = await begin({ upload: { renamed: true } });
    check("its functions for messages: still looked for", b.p.state("message.send"), "starting");
    await everything(b);
    check("nothing gets out", [state(b), b.names().length], [NONE, 1]);
    b.p.discord.fire(10000);
    await spin(b.p);
    check("and after a while the part counts as missing", b.p.state("message.send"), "missing");
    // Its functions for requests: nothing can be held, so that is said, once.
    const filler = Object.fromEntries(Array.from({ length: 220 }, (_, i) => [`filler/${i}.tsx`, () => ({})]));
    const none = await begin({ files: { [PATH]: () => ({ fetchIt() { } }), ...filler } });
    none.p.discord.fire(60000);
    await spin(none.p);
    check("its functions for requests: the user is told, once", none.d.alerts.map(a => [a.title, NAMES.every(n => a.text.includes(n))]), [["Not protected", true]]);
    const calm = await begin({ plugins: [], files: { [PATH]: () => ({ fetchIt() { } }), ...filler }, bridge: { isOn: name => name === "Cinder" } });
    calm.p.discord.fire(60000);
    await spin(calm.p);
    check("nobody who has none of them on", calm.d.alerts, []);
    const other = await begin({ plugins: ["ignoreActivities"], files: { [PATH]: () => ({ fetchIt() { } }), ...filler }, bridge: { isOn: name => name === "Cinder" || name === "IgnoreActivities" } });
    other.p.discord.fire(60000);
    await spin(other.p);
    check("nor somebody who only hides activities, which isn't a request", other.d.alerts, []);
}
{   // ---- 4. files that go other ways ----
    const ways = {
        "a forum post": f => ["/channels/1/threads", { name: "post", message: { content: "x", attachments: f } }],
        "a slash command": f => ["/interactions", { type: 2, session_id: "s", data: { name: "petpet", options: [{ type: 11, value: 0 }], attachments: f } }],
        "a way we don't know": f => ["/channels/1/new-thing", { deep: { deeper: [{ attachments: f }] } }],
        "an edit with a new file": f => ["/channels/1/messages/5", { content: "x", attachments: [{ id: "123456789012345678", filename: "there already.png" }, ...f] }],
    };
    for (const [what, make] of Object.entries(ways)) for (const own of [false, true]) {
        const b = await begin({ upload: { own } }), f = b.up.file(MINE);
        await b.end(b.up.upload("1", f));
        const [url, body] = make(b.up.payload([f])), post = (u, x) => /messages\/5$/.test(u) ? b.end(http(b.p).patch({ url: u, body: x })) : b.post(u, x);
        check(`${what}${own ? ", named from another field" : ""}: sent, under the name it was uploaded under`, [await post(url, body), b.leaks(), b.names().filter(n => n !== "there already.png").every(n => n === b.server.sent[0].body.files[0].filename)], [200, [], true]);
        const [url2, body2] = make([{ id: "0", filename: MINE, uploaded_filename: "0c5e/never_seen.png" }]);
        check(`${what}: an upload that Cinder didn't see isn't sent`, [await post(url2, body2), b.leaks(), b.d.alerts.map(a => [a.title, a.buttons.map(x => x.text)])], ["waits", [], [["Not sent yet", ["Send anyway", "Not now"]]]]);
        await b.answer("Not now");
        check(`${what}: nor after "Not now"`, [b.server.sent.length, b.leaks()], [2, []]);
    }
    const b = await begin();
    check("a form with a file", [await b.post("/channels/1/messages", { _parts: [["files[0]", { uri: "file:///x", name: MINE, type: "image/png" }]] }), b.leaks()], ["waits", []]);
    check("a body that is text already", [await b.post("/channels/1/messages", JSON.stringify({ attachments: [{ id: "0", filename: MINE }] })), b.leaks()], ["waits", []]);
    b.d.alerts.length = 0;
    check("an old file in an edit, no file, no JSON", [await b.end(http(b.p).patch({ url: "/channels/1/messages/5", body: { attachments: [{ id: "123456789012345678", filename: "old.png" }] } })), await b.post("/guilds/1/roles", { name: "attachments" }), await b.post("/x", "plain text"), b.d.alerts], [200, 200, 200, []]);
    // Discord's answer to an upload, in another order.
    const c = await begin();
    await c.post("/channels/1/attachments", { files: [{ id: "7", filename: "Anna passport.png" }, { id: "8", filename: "Anna passport.pdf" }] });
    const [, second] = c.server.sent[0].body.files;
    ok("each keeps its ending", second.filename.endsWith(".pdf"));
}
{   // ---- 5. Discord starts its engine again ----
    const b = await begin({ plugins: [...PROTECTORS, "textReplace"], settings: { TextReplace: { stringRules: [{ id: "1", name: "", find: "omw", replace: "on my way", onlyIfIncludes: "" }], regexRules: [] } } });
    await b.file(b.up.file(MINE), "omw");
    const d = makeDiscord(), up = uploader();
    b.p.discord = b.p.startDiscord({ ...d.files, ...b.server.modules, ...up.modules, [CHAT]: [() => ({ chatInputHandleSendText() { } }), [ACTIONS]] });
    await spin(b.p);
    for (const text of ["on my way", "omw"]) {
        const sending = b.p.discord.r(ACTIONS).default.sendMessage("1", { content: text }, true, { attachmentsToUpload: [up.file(MINE)] });
        await b.end(sending);
    }
    check("the same text again: the file has another name", [b.contents(), b.leaks()], [["on my way", "on my way", "on my way"], []]);
}
{   // ---- 6. names without an ending ----
    const b = await begin();
    const names = ["Contract v1.2 Anna Svensson", "Dr. Anna Svensson", "Anna.Svensson", "Anna", ".Anna", "Anna.tar.gz", "Anna.png", "Anna.JPEG"];
    for (const n of names) await b.end(b.up.upload("1", b.up.file(n)));
    const sent = b.server.sent.map(s => s.body.files[0].filename);
    ok("nothing of the name is left", !/svensson|anna/i.test(sent.join()), sent.join());
    check("a real ending stays", sent.map(n => n.slice(7)), ["", "", "", "", "", ".tar.gz", ".png", ".JPEG"]);
}
{   // ---- 8. the way out: "Change my messages" is off ----
    for (const options of [{}, { crashed: NAMES }, { without: ["http.request"] }, { without: ["message.send"] }]) {
        const b = await begin({ ...options, settings: { Cinder: { changeMessages: false } } }), what = JSON.stringify(options);
        await b.file();
        check(`${what}: files go out as they are`, [b.names(), b.d.alerts], [[MINE], []]);
        await b.typing();
        check(`${what}: typing is another matter`, b.leaks().includes("typing"), false);
    }
}
{   // ---- switches that can't be read ----
    let broken = false;
    const b = await begin();
    const real = b.p;
    ok("ready", real.state("http.request") === "yes");
    const c = await begin({ bridge: { isOn: () => { throw Error("no settings"); } } });
    await everything(c);
    check("count as on", c.leaks(), []);
    const saved = new Set(NAMES.concat("Cinder"));
    const e = await begin({ plugins: [], bridge: { isOn: name => { if (broken) throw Error("no settings"); return saved.has(name) && name === "Cinder"; } } });
    await e.typing();
    broken = true;
    await e.typing();
    check("or as they were the last time", e.leaks(), ["typing", "typing"]);
}
{   // ---- uploaded, and then the plugin goes off: nobody looks at the message any more, and the names still agree ----
    for (const [what, file, change] of [["as it was", {}], ["converted by Discord", { converted: "Anna passport.webp" }], ["named anew by Discord afterwards", {}, f => { f.filename = "Anna passport.webp"; }]]) {
        const b = await begin({ upload: { early: true } }), f = b.up.file(MINE, file);
        await b.end(b.up.choose("1", f));
        const [under] = b.server.sent.at(-1).body.files.map(x => x.filename);
        for (const name of NAMES) b.p.setPlugin(name, false);
        await spin(b.p);
        change?.(f);
        const crossed = [], from = b.p.host.from;
        b.p.host.from = (s, id, name, args) => { if (id === "message.send") crossed.push(args); return from(s, id, name, args); };
        await b.file(f);
        await b.file(f, "look", { location: "explicit_retry" });
        check(`${what}: under the name of its upload, also when it is sent again`, [b.names(), LEAK.test(under), b.leaks(), b.d.alerts], [[under, under], false, [], []]);
        check(`${what}: and Cinder's runtime sees nothing of it`, crossed, []);
    }
    // Not only a message, and also when message.send is left out: the last look at the request does it.
    const others = {
        "a forum post": f => ["/channels/1/threads", { name: "post", message: { content: "x", attachments: f } }],
        "a command": f => ["/interactions", { type: 2, data: { attachments: f } }],
        "JSON text": f => ["/channels/1/messages", JSON.stringify({ content: "x", attachments: f })],
        "a message with another file that is new": f => ["/channels/1/messages", { attachments: [...f, { id: "1", filename: "b.png", uploaded_filename: "0c5e/b.png" }] }],
    };
    for (const without of [[], ["message.send"], ["http.request", "message.send"]]) {
        const b = await begin({ upload: { early: true } }), f = b.up.file(MINE);
        await b.end(b.up.choose("1", f));
        const [under] = b.server.sent.at(-1).body.files.map(x => x.filename);
        b.p.setPlugin("AnonymiseFileNames", false);
        await spin(b.p);
        if (without.length) for (const id of without) b.p.host.state(b.p.discord.session, id, "missing");
        for (const [what, make] of Object.entries(others)) {
            b.server.sent.length = 0;
            const status = await b.post(...make([{ id: "0", filename: MINE, uploaded_filename: f.uploadedFilename }])), text = JSON.stringify(b.server.sent.at(-1)?.body);
            check(`${what}${without.length ? `, without ${without.join(" and ")}` : ""}: goes at once, under the name of the upload`, [status, text.includes(under), LEAK.test(text), text.includes("b.png"), b.d.alerts.length], [200, true, false, what.includes("new"), 0]);
        }
    }
    // What was uploaded as it is stays as it is, and a new name from the user counts.
    const b = await begin({ plugins: ["silentTyping"], upload: { early: true } }), f = b.up.file(MINE);
    await b.end(b.up.choose("1", f));
    await b.post("/channels/1/messages", { attachments: [{ id: "0", filename: "another.png", uploaded_filename: f.uploadedFilename }] });
    check("a file that no plugin has named: as Discord sends it", b.names(), ["another.png"]);
}
{   // ---- a request for places: only its list has names, and those are the plugins' ----
    const file = more => ({ id: "0", filename: MINE, file_size: 1, ...more }), go = async (body, name) => { const b = await begin(); return [await b.post("/channels/1/attachments", body), b.leaks(), b.d.alerts.length]; };
    for (const [what, body] of Object.entries({ "a list beside it": { files: [file()], attachments: [{ id: "0", filename: MINE }] }, "an object beside it": { files: [file()], note: { filename: "b.png" } }, "the name in another field": { files: [file({ title: MINE })] },
        "its own name without the ending": { files: [file({ original: "Anna passport" })] }, "as a part of a text": { files: [file({ note: `from ${MINE}` })] }, "in JSON": { files: [file({ data: JSON.stringify({ filename: "b.png" }) })] }, "in an address": { files: [file({ uri: `file:///x/${MINE}` })] } }))
        check(`${what}: waits`, await go(body), ["waits", [], 1]);
    for (const [what, body] of Object.entries({ "nothing else": { files: [file()] }, "what kind of file it is": { files: [{ ...file(), filename: "image.png", content_type: "image/png", is_clip: false }] }, "a name that is only a mark": { files: [file({ filename: "SPOILER_" })] }, "a short name": { files: [file({ filename: "a.png", content_type: "image/apng" })] } }))
        check(`${what}: goes`, await go(body), [200, [], 0]);
}
{   // ---- a cancelled file doesn't come back ----
    const { endPass, hasPass, pass } = await import("../host/react-native/lib/filenames.js");
    const ask = f => ({ files: [{ filename: f.filename }] });
    for (const [what, make] of Object.entries({ "a value": () => ({ filename: "a.png", status: "NOT_STARTED" }), "a class of its own": () => new class { #s = "NOT_STARTED"; filename = "a.png"; get status() { return this.#s; } set status(s) { this.#s = s; } } })) {
        const f = make(), was = Object.getOwnPropertyDescriptor(f, "status");
        pass([f]);
        f.status = "UPLOADING";
        const read = f.status; f.status = "CANCELED";
        const seen = f.status; f.status = "NOT_STARTED";
        check(`${what}: its status is what Discord sets, and it is over`, [read, seen, hasPass(ask(f))], ["UPLOADING", "CANCELED", false]);
        check(`${what}: nothing of ours stays on it`, [Object.getOwnPropertyDescriptor(f, "status"), Object.getOwnPropertyDescriptor(f, "filename").value], [was && { ...was, value: "NOT_STARTED" }, "a.png"]);
        const g = make(); pass([g]); g.status = "UPLOADING";
        check(`${what}: going on is no end`, hasPass(ask(g)), true);
    }
    // Its status is changed in a way nobody hears of: seen at the next look, and then for good.
    let s = "NOT_STARTED"; const h = { filename: "a.png", get status() { return s; } };
    pass([h]); s = "CANCELED"; const first = hasPass(ask(h)); s = "NOT_STARTED";
    check("noticed late: over as well", [first, hasPass(ask(h))], [false, false]);
    endPass();
}
{   // ---- how much is looked at ----
    const { settle } = await import("../host/react-native/lib/filenames.js");
    let looks = 0;
    const counted = o => new Proxy(o, { get(t, k) { if (typeof k === "string" && k in t) looks++; return t[k]; } }), look = options => { looks = 0; const { unknown } = settle(options); return [unknown, looks]; };
    let v = counted({ a: 1 }); for (let i = 0; i < 30; i++) v = counted({ a: v, b: v });
    check("one object used twice, thirty times over: once each", look({ body: v }), [false, 61]);
    const ring = Array.from({ length: 12 }, () => ({})), all = ring.map(counted); for (const o of ring) all.forEach((x, i) => { o[`n${i}`] = x; });
    ok("twelve that all name each other: beside the body, once each", look({ body: {}, context: all[0] })[1] <= 144);
    check("in the body it ends at the first circle", [look({ body: all[0] })[0], looks < 20], [true, true]);
    const many = counted({ list: Array.from({ length: 1000 }, () => counted({ a: 1 })) });
    check("something unreadable: nothing after it is looked at", look({ body: { x: new Map([[1, 1]]), many } }), [true, 0]);
    // Nothing is on that protects names: a request isn't looked at.
    for (const [what, options] of Object.entries({ "nothing is on": { plugins: [] }, "others are": { plugins: ["silentTyping", "noTrack"] }, "it is switched off": {} })) {
        const b = await begin(options); if (what === "it is switched off") { b.p.setPlugin("AnonymiseFileNames", false); await spin(b.p); }
        looks = 0; await b.end(http(b.p).post({ url: "/channels/1/messages", body: { attachments: [{ id: "0", filename: MINE }] }, context: counted({ a: counted({ b: 1 }) }) }));   // (the fake server itself reads a body)
        check(`${what}: not a single look`, [looks, b.d.alerts.length, b.server.sent.length], [0, 0, 1]);
    }
}
{   // ---- Discord's own reports ----
    for (const url of ["/science", "/metrics/v2"]) {
        const b = await begin({ plugins: ["anonymiseFileNames"] });
        check(`${url} with a file's name: stays here, Discord hears that it arrived, and nobody is asked`, [await b.post(url, { events: [{ type: "x", properties: { filename: MINE } }] }), b.server.sent.length, b.d.alerts.length], [204, 0, 0]);
        await b.post(url, { events: [{ type: "x", properties: { n: 1 } }] });
        check(`${url} without one: goes`, b.server.sent.length, 1);
    }
}
{   // ---- the file itself, to where Discord said ----
    const b = await begin(); let place;
    await b.end(http(b.p).post({ url: "/channels/1/attachments", body: { files: [{ id: "0", filename: MINE, file_size: 1 }] } }).then(r => { [place] = r.body.attachments; }));
    const put = (url, body = new Uint8Array([137, 80, 78, 71])) => b.end(http(b.p).put({ url, body }));
    b.server.sent.length = 0;
    check("goes, whatever it is, also in parts", [await put(place.upload_url), await put(`${place.upload_url}&part=2`), await put(place.upload_url, { uri: "file:///x", filename: MINE }), b.d.alerts.length], [200, 200, 200, 0]);
    check("another address waits", [await put("https://discord-attachments-uploads-prd.storage.googleapis.com/y?upload_id=1"), await put("https://example.com/x"), b.d.alerts.length], ["waits", "waits", 2]);
    // Discord's answer doesn't say which of two files a place is for, so neither has its name for certain.
    const u = await begin(), at = n => `https://discord-attachments-uploads-prd.storage.googleapis.com/unclear${n}?upload_id=1`;
    u.server.reply = r => ({ ...r, body: { attachments: [0, 1].map(n => ({ upload_filename: `0c5e/other${n}`, upload_url: at(n) })) } });
    await u.end(http(u.p).post({ url: "/channels/1/attachments", body: { files: [{ id: "0", filename: MINE, file_size: 1 }, { id: "1", filename: "Anna passport.pdf", file_size: 1 }] } }));
    check("one that could be for either of two files waits", [await u.end(http(u.p).put({ url: at(0), body: new Uint8Array([1]) })), u.d.alerts.length], ["waits", 1]);
    // One that Discord named for a file nobody saw: its request for places never came by us.
    const c = await begin();
    check("one that we never heard of waits", [await c.end(http(c.p).put({ url: place.upload_url, body: new Uint8Array([1]) })), c.d.alerts.length], ["waits", 1]);
}
{   // ---- one address, however it is written ----
    const { pathOf, routeOf } = await import("../host/routes.mjs");
    const same = ["https://discordapp.com/api/v9/channels/1/typing", "https://ptb.discordapp.com/api/channels/1/typing", "https://discord.com:443/api/v9/channels/1/typing", "https://a:b@discord.com/api/v9/channels/1/typing", "//discord.com/api/v9/channels/1/typing", "https://discord.com./channels/1/typing",
        "/channels/./1/typing", "/x/../channels/1/typing", "/channels/1/x/../typing", "/../../channels/1/typing", "/channels/1/%2e/typing", "/x/%2E%2e/channels/1/typing", " /channels/1/typing ", "\n/channels/1/ty\tping", "/channels/1%20/typing", "\\channels\\1\\typing", "https:\\\\discord.com\\api\\v9\\channels\\1\\typing", "/api/v9/api/v9/channels/1/typing", "channels/1/typing", new String("/channels/1/typing")];
    for (const url of same) {
        const b = await begin();
        check(`${JSON.stringify(url)}: typing, as Discord thinks, has arrived`, [await b.end(http(b.p).post({ url })), b.leaks()], [204, []]);
    }
    const t = await begin();
    for (const url of ["https://discordapp.com/api/v9/science", "//discord.com/api/v9/science", "/./science", " /science", new String("/science")]) await t.end(http(t.p).post({ url, body: { events: [{ type: "x" }] } }));
    check("tracking", t.leaks(), []);
    const others = ["https://example.com/channels/1/typing", "https://notdiscord.com/channels/1/typing", "https://discord.com.example.com/channels/1/typing", "https://example.com/?x=https://discord.com/channels/1/typing", "//example.com/channels/1/typing", "https://discord.com@example.com/channels/1/typing", "file:///channels/1/typing"];
    check("another host's address is none of them", others.filter(u => routeOf(pathOf(u)) === "/channels/:id/typing"), []);
    check("what is in a path and a query stays", ["/channels/1/messages/2/reactions/%F0%9F%91%8D/@me?type=0&x=%2F..%2F", "/channels/1/messages/search?content=a%20b%20&x=/../", "/channels/1/messages/2/reactions/a%2Fb/@me"].map(pathOf), ["/channels/1/messages/2/reactions/%F0%9F%91%8D/@me?type=0&x=%2F..%2F", "/channels/1/messages/search?content=a%20b%20&x=/../", "/channels/1/messages/2/reactions/a%2Fb/@me"]);
    const b = await begin(); b.p.setPlugin("SilentTyping", false); await spin(b.p);
    await b.end(http(b.p).post({ url: "https://discordapp.com/api/v9/channels/1/typing" }));
    check("and the request itself is Discord's own", b.server.sent.map(s => s.url), ["https://discordapp.com/api/v9/channels/1/typing"]);
}
{   // ---- the mark of a spoiler: the user can take it away, and nothing else does ----
    const { rename } = await import("../host/react-native/lib/filenames.js");
    const named = (device, more) => { const f = { filename: device, ...more }; rename(f, "abc.HEIC"); return f; }, set = (f, ...names) => names.map(n => { f.filename = n; return f.filename; });
    check("by the file's own name, and by the made-up one", [set(named("SPOILER_Anna.HEIC"), "Anna.HEIC"), set(named("SPOILER_Anna.HEIC"), "abc.HEIC")], [["abc.HEIC"], ["abc.HEIC"]]);
    check("set, taken away, set again", set(named("Anna.HEIC"), "SPOILER_Anna.HEIC", "Anna.HEIC", "SPOILER_abc.HEIC", "abc.HEIC"), ["SPOILER_abc.HEIC", "abc.HEIC", "SPOILER_abc.HEIC", "abc.HEIC"]);
    check("a conversion doesn't", set(named("SPOILER_Anna.HEIC"), "Anna.jpg"), ["SPOILER_abc.jpg"]);
    check("nor does a name we don't know", set(named("SPOILER_Anna.HEIC"), "image0.HEIC", "Anna"), ["SPOILER_abc.HEIC", "SPOILER_abc.HEIC"]);
    check("nor Discord while it uploads", ["STARTED", "UPLOADING"].map(status => set(named("SPOILER_Anna.HEIC", { status }), "Anna.HEIC")[0]), ["SPOILER_abc.HEIC", "SPOILER_abc.HEIC"]);
    check("before that it is the user", set(named("SPOILER_Anna.HEIC", { status: "NOT_STARTED" }), "Anna.HEIC"), ["abc.HEIC"]);
    // After the upload: what the message says.
    const b = await begin(); let place;
    await b.end(http(b.p).post({ url: "/channels/1/attachments", body: { files: [{ id: "0", filename: "SPOILER_Anna passport.png", file_size: 1 }] } }).then(r => { place = r.body.attachments[0].upload_filename; }));
    const made = b.server.sent[0].body.files[0].filename, sent = async filename => { b.server.sent.length = 0; await b.post("/channels/1/messages", { attachments: [{ id: "0", filename, uploaded_filename: place }] }); return b.server.sent[0].body.attachments[0].filename; };
    ok("uploaded with the mark", made.startsWith("SPOILER_"));
    check("the made-up name without it: taken away. Any other: it stays", [await sent(made.slice(8)), await sent("Anna passport.png"), await sent(""), await sent(made)], [made.slice(8), made, made, made]);
}
{   // ---- a file object that keeps its name in its own way ----
    const { endPass, hasPass, pass, rename } = await import("../host/react-native/lib/filenames.js");
    class Upload { #name; sets = 0; constructor(name) { this.#name = name; } get filename() { return this.#name; } set filename(n) { this.#name = n; this.sets++; } inside() { return this.#name; } convert() { this.#name = this.#name.replace(/\.\w+$/, ".jpg"); } }
    const f = new Upload("a.HEIC");
    pass([f]);
    f.filename = "b.HEIC";
    const during = [f.filename, f.inside(), f.sets, Object.keys(f)];
    f.convert();
    const converted = [f.filename, hasPass({ files: [{ filename: f.filename }] })];
    f.filename = "c.png";
    check("while it may go: its own setter hears of it", during, ["b.HEIC", "b.HEIC", 1, ["sets"]]);
    check("what its class changes inside counts too", converted, ["b.jpg", true]);
    check("afterwards it is what it was", [f.filename, f.inside(), f.sets, Object.hasOwn(f, "filename")], ["c.png", "c.png", 2, false]);
    const g = new Upload("Anna.HEIC");
    rename(g, "abc.HEIC");
    const first = [g.filename, g.inside()];
    g.filename = "Anna.jpg";
    check("a made-up name is in it as well, and follows a conversion", [first, g.filename, g.inside()], [["abc.HEIC", "abc.HEIC"], "abc.jpg", "abc.jpg"]);
    const both = new Upload("Anna.HEIC");
    rename(both, "abc.HEIC"); pass([both]); both.filename = "Anna.jpg"; endPass(); both.filename = "SPOILER_abc.jpg";
    check("named, allowed, over: still named", [both.filename, both.inside()], ["SPOILER_abc.jpg", "SPOILER_abc.jpg"]);
    const reads = { get filename() { return "fixed.png"; } };
    pass([reads]); reads.filename = "x"; endPass();
    check("one that can only be read", reads.filename, "fixed.png");
    const child = Object.create({ filename: "from above.png" });
    pass([child]); child.filename = "own.png"; endPass();
    check("a name from its prototype", [child.filename, Object.getPrototypeOf(child).filename], ["own.png", "from above.png"]);
}
{   // ---- its size, whatever the object calls it ----
    const { endPass, hasPass, pass } = await import("../host/react-native/lib/filenames.js");
    const goes = (more, size, chat = "1") => { const channel = chat || undefined; endPass(); const f = { filename: "a.png", ...more }; pass([f], channel); return hasPass({ files: [{ filename: f.filename, file_size: size }] }, channel); };
    check("Discord's own word", [goes({ currentSize: 5 }, 5), goes({ currentSize: 5 }, 6), goes({ currentSize: 5, size: 6 }, 6)], [true, false, false]);
    check("another word, or in what it is made of", [goes({ size: 5 }, 5), goes({ size: 5 }, 6), goes({ item: { fileSize: 5 } }, 5), goes({ item: { file: { size: 5 } } }, 6)], [true, false, true, false]);
    check("it says nothing: known by its chat, and without that not at all", [goes({}, 5), goes({}, 5, ""), goes({}, undefined, "")], [true, false, true]);
    endPass();
}
{   // ---- a request that is text ----
    const b = await begin(); let place;
    await b.end(http(b.p).post({ url: "/channels/1/attachments", body: { files: [{ id: "0", filename: MINE, file_size: 1 }] } }).then(r => { place = r.body.attachments[0].upload_filename; }));
    const made = b.server.sent[0].body.files[0].filename, go = async body => { b.server.sent.length = 0; const r = await b.post("/channels/1/messages", body); return b.server.sent[0]?.options.body ?? r; };
    const file = `{ "id": "0",  "filename" : "${MINE}", "uploaded_filename":"${place}" }`, right = file.replace(MINE, made);
    const plain = `\ufeff {"nonce":12345678901234567890, "a":1.0,"b":1e2, "c":"\\u00e9\\/", "attachments":[] }\n`;
    check("nothing to change: the same, letter for letter", await go(plain), plain);
    const around = x => `\ufeff {"nonce":12345678901234567890, "a":1.0, "list":[ 1, {"x":[true,null]}, "\\"filename\\"" ],"attachments":[ ${x} , ${x}],"filename2":"\\u00e9"}\n`;
    check("a name to change: only that", await go(around(file)), around(right));
    const inner = x => `{"big":98765432109876543210,"payload_json":${JSON.stringify(`{"n":12345678901234567890,"attachments":[${x}]}`)}}`;
    check("JSON in JSON: the same", await go(inner(file)), inner(right));
    b.d.alerts.length = 0;
    check("a key twice: nobody knows which one counts, so it waits", [await go(`{"attachments":[{"id":"0","filename":"${MINE}","filename":"${made}","uploaded_filename":"${place}"}]}`), b.d.alerts.length], ["waits", 1]);
}
{   // ---- Discord has renamed something: one question for the files of one message, and only for those ----
    const renamed = { upload: { renamed: true }, crashed: NAMES }, three = (b, n = 1) => [0, 1, 2].map(i => b.up.file(`Anna passport ${n}${i}.png`));
    const send = (b, channel, content, files) => { b.p.discord.r(ACTIONS).default.sendMessage(channel, { content }, true, { attachmentsToUpload: files })?.catch?.(() => { }); return spin(b.p, 40); };
    for (const late of [false, true]) {
        const when = late ? "the part counts as missing" : "still looked for";
        let b = await begin(renamed);
        if (late) { b.p.discord.fire(10000); await spin(b.p); }
        check(`${when}: its state`, b.p.state("message.send"), late ? "missing" : "starting");
        await send(b, "1", "three", three(b)); await b.answer("Send anyway"); await spin(b.p, 60);
        check(`${when}: three files, one question, all go`, [b.d.alerts.length, b.contents(), b.names().length], [1, ["three"], 3]);
        b.server.sent.length = 0;
        await send(b, "1", "next", three(b, 2));
        check(`${when}: the next message is asked about again`, [b.d.alerts.length, b.server.sent.length], [2, 0]);
        await b.answer("Not now");
    }
    const b = await begin(renamed);
    await send(b, "1", "one", three(b, 1)); await send(b, "1", "two", three(b, 2));
    check("two messages of one chat: two questions", b.d.alerts.length, 2);
    await b.answer("Send anyway"); await spin(b.p, 60);
    check("one answer sends one message", [b.contents(), b.leaks().filter(l => /messages/.test(l)).length], [["two"], 1]);
    // The plugin works: nobody is asked.
    const c = await begin({ upload: { renamed: true } });
    await send(c, "1", "fine", three(c));
    check("the plugin works: no question, other names", [c.d.alerts.length, c.contents(), c.leaks()], [0, ["fine"], []]);
    // Discord's function gets the same objects, and what it gives comes back.
    const seen = [], odd = () => ({ default: { sendMessage(...a) { seen.push(a); return "sent"; } } });
    const plain = await begin({ plugins: [], files: { [ACTIONS]: odd } }), options = { attachmentsToUpload: [{ filename: "a.png" }, { filename: "b.png" }] };
    check("nothing to protect: the same objects, and nothing on the files", [plain.p.discord.r(ACTIONS).default.sendMessage("1", options, true, options, 5), seen[0][1] === options, seen[0][3] === options, seen[0].length,
        Object.getOwnPropertyDescriptor(options.attachmentsToUpload[0], "filename").value], ["sent", true, true, 5, "a.png"]);
}
{   // ---- message.send is left out, for example after a crash: nothing touches Discord's functions for messages ----
    for (const crashed of [[], NAMES]) {
        const what = crashed.length ? "the plugins are off as well" : "the plugins run", up = uploader();
        // Discord's own module, and what it was before anything could change it.
        let actions, before;
        const own = (...a) => { const out = up.modules[ACTIONS](...a); actions = out.default; before = Object.getOwnPropertyDescriptors(actions); return out; };
        const b = await begin({ without: ["message.send"], crashed, files: { ...up.modules, [ACTIONS]: own } });
        const same = () => { const now = Object.getOwnPropertyDescriptors(actions); return Object.keys(now).join() === Object.keys(before).join() && Object.keys(now).every(k => ["value", "get", "set", "writable", "enumerable", "configurable"].every(x => now[k][x] === before[k][x])); };
        const exported = b.p.discord.r(ACTIONS).default;
        check(`left out, ${what}: every function is Discord's own`, [exported === actions, Object.keys(before).length, same()], [true, 4, true]);
        const files = [0, 1, 2].map(i => up.file(`Anna passport ${i}.png`));
        exported.sendMessage("1", { content: "three" }, true, { attachmentsToUpload: files })?.catch?.(() => { });
        await spin(b.p, 40);
        check(`left out, ${what}: still Discord's own after a message`, same(), true);
        if (!crashed.length) { check("left out, the plugins run: no question, other names", [b.d.alerts.length, b.contents(), b.leaks()], [0, ["three"], []]); continue; }
        check("left out: before an answer, nothing on the files, and nothing got out", [files.map(f => Object.getOwnPropertyDescriptor(f, "filename").value), b.server.sent], [[0, 1, 2].map(i => `Anna passport ${i}.png`), []]);
        for (let i = 0; i < 3; i++) { await b.answer("Send anyway"); await spin(b.p, 60); }
        check("left out: a question for each of three files, then the message goes", [b.d.alerts.length, b.contents(), b.names().length], [3, ["three"], 3]);
    }
}
{   // ---- a plugin that protects names and texts ----
    const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-gate-"));
    process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
    fs.writeFileSync(path.join(tmp, "index.ts"), `import definePlugin from "@utils/types";
        const hide = f => ({ ...f, filename: "x.png" });
        export default definePlugin({ name: "Both", description: "", authors: [{ name: "Somebody" }], protects: ["file names", "message text"], onBeforeMessageSend(_, m) { m.content = m.content.replace("secret", "***"); }, onBeforeMessageEdit(_, __, m) { m.content = m.content.replace("secret", "***"); },
            httpRequest: { "POST /channels/:id/attachments": b => ({ ...b, files: b.files.map(hide) }), "POST /channels/:id/messages": b => b.attachments ? { ...b, attachments: b.attachments.map(hide) } : undefined } });`);
    const both = path.relative(path.join(R, "plugins"), tmp).replaceAll("\\", "/"), unknown = ["/channels/1/threads", { message: { attachments: [{ id: "0", filename: MINE, uploaded_filename: "0c5e/never_seen.png" }] } }];
    let b = await begin({ known: [], plugins: [both] });
    check("a file nobody knows waits for it too", [await b.post(...unknown), b.leaks(), b.d.alerts.length], ["waits", [], 1]);
    await b.file(b.up.file(MINE), "a secret"); await b.text("secret 2");
    check("it works: names and texts", [b.contents(), b.leaks(), b.names()], [["a ***", "*** 2"], [], ["x.png"]]);
    b = await begin({ known: [], plugins: [both], crashed: ["Both"] });
    check("off after a crash: a text waits as well", [await b.text("a secret"), b.contents(), b.d.alerts.length], ["waits", [], 1]);
    b = await begin({ known: [], plugins: [both], crashed: ["Both"], settings: { Cinder: { changeMessages: false } } });
    await b.text("a secret"); await b.file(b.up.file(MINE), "look");
    check("message changes are off: both go as they are", [b.contents(), b.names(), b.d.alerts.length], [["a secret", "look"], [MINE], 0]);
}
done();
