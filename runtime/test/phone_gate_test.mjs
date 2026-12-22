// "A plugin that says on is on": what SilentTyping, NoTrack and AnonymiseFileNames protect never leaves the phone while the
// user has them on, whatever of Cinder is missing, broken or late (react-native/always/gate.js, lib/http.js).
import { startPhone } from "./phone.mjs";
import { makeDiscord } from "./phone_discord.mjs";
import { api, http, PATH, placed, uploader } from "./phone_http.mjs";
import { check, done, ok } from "./harness.mjs";

const ACTIONS = "actions/MessageActionCreators.tsx", CHAT = "modules/chat_input/native/ChatInput.tsx";
const PROTECTORS = ["silentTyping", "noTrack", "anonymiseFileNames"], NAMES = ["SilentTyping", "NoTrack", "AnonymiseFileNames"];
const MINE = "Anna passport.png", LEAK = /anna.?passport/i;
const spin = async (p, n = 16) => { for (let i = 0; i < n; i++) { await p.settle(); await new Promise(r => setImmediate(r)); } };

async function begin({ upload = {}, plugins = PROTECTORS, settings, files = {}, ...options } = {}) {
    const server = api(placed), up = uploader(upload), d = makeDiscord();
    const p = await startPhone({ plugins, settings: { SilentTyping: { isEnabled: true }, ...settings }, ...options,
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
            [b.d.alerts.map(a => [a.title, /AnonymiseFileNames protects file names, but it can't work right now/.test(a.text), a.buttons.map(x => x.text)]), b.names().length],
            needed ? [[["Not sent", true, ["Switch it off", "Not now"]]], 0] : [[], 1]);
        // The way out.
        for (const name of NAMES) b.p.setPlugin(name, false);
        await spin(b.p);
        b.server.sent.length = 0;
        await b.typing();
        await b.file(b.up.file(MINE), "now");
        check(`${what}: once they are off, everything goes out`, [b.leaks().sort(), b.contents()], [["name in /channels/1/attachments", "name in /channels/1/messages", "typing"], ["now"]]);
    }
    // "Switch it off" in the dialog does that, also when no crash is the reason.
    const b = await begin({ without: ["http.request"] });
    await b.file();
    b.d.alerts[0].buttons.find(x => x.text === "Switch it off").onPress();
    await spin(b.p);
    await b.file(b.up.file(MINE), "again");
    check("switched off in the dialog: it goes out", b.contents(), ["again"]);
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
    check("the dialog", buttons.map(x => x.text), ["Try again", "Switch it off", "Not now"]);
    buttons[0].onPress();
    await crashed.file(crashed.up.file(MINE), "again");
    check("tried again, at once: under another name", [crashed.contents().includes("again"), crashed.leaks()], [true, []]);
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
        const [url, body] = make(b.up.payload([f]));
        check(`${what}${own ? ", named from another field" : ""}: sent, under the name it was uploaded under`, [await b.post(url, body), b.leaks(), b.names().filter(n => n !== "there already.png").every(n => n === b.server.sent[0].body.files[0].filename)], [200, [], true]);
        const [url2, body2] = make([{ id: "0", filename: MINE, uploaded_filename: "0c5e/never_seen.png" }]);
        check(`${what}: an upload that Cinder didn't see isn't sent`, [await b.post(url2, body2), b.leaks(), b.d.alerts.map(a => a.title)], [403, [], ["Not sent"]]);
    }
    const b = await begin();
    check("a form with a file", [await b.post("/channels/1/messages", { _parts: [["files[0]", { uri: "file:///x", name: MINE, type: "image/png" }]] }), b.leaks()], [403, []]);
    check("a body that is text already", [await b.post("/channels/1/messages", JSON.stringify({ attachments: [{ id: "0", filename: MINE }] })), b.leaks()], [403, []]);
    b.d.alerts.length = 0;
    check("an old file, no file, no JSON", [await b.post("/channels/1/messages", { attachments: [{ id: "123456789012345678", filename: "old.png" }] }), await b.post("/guilds/1/roles", { name: "attachments" }), await b.post("/x", "plain text"), b.d.alerts], [200, 200, 200, []]);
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
done();
