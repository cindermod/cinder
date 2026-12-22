// CustomRPC on a phone, from its normal file: one activity, of what the user typed and nothing else, and gone at once
// (runtime/host/*/activity.own.js). Discord's dispatcher and stores are written anew after 359.0, as deep as Cinder looks.
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const PROFILE = { id: "a", label: "SECRET-LABEL", appName: "Reading", details: "a book", state: "chapter 2", type: 3, detailsURL: "https://example.com/book", buttonOneText: "Look", buttonOneURL: "https://example.com/", partySize: 1, partyMaxSize: 4 };
const SHOWN = { type: 3, flags: 1, name: "Reading", application_id: "0", details: "a book", state: "chapter 2", details_url: "https://example.com/book", party: { size: [1, 4] }, buttons: ["Look"], metadata: { button_urls: ["https://example.com/"] } };

function makeActivities() {
    const x = { user: { id: "10" }, apps: {}, events: [] };
    const subscribers = {};
    const dispatcher = {
        subscribe(type, f) { (subscribers[type] ??= []).push(f); },
        dispatch(a) {
            x.events.push(a);
            if (a.type === "START_SESSION") x.apps = {};
            if (a.type === "LOCAL_ACTIVITY_UPDATE") { if (a.activity) x.apps[a.socketId] = a.activity; else delete x.apps[a.socketId]; }
            for (const f of subscribers[a.type] ?? []) f(a);
        },
    };
    x.files = { "Dispatcher.tsx": () => ({ default: dispatcher }), "stores/LocalActivityStore.tsx": () => ({ default: { getActivities: () => Object.values(x.apps) } }), "stores/UserStore.tsx": () => ({ default: { getCurrentUser: () => x.user } }) };
    x.now = () => Object.values(x.apps);
    return Object.assign(x, { dispatcher });
}
async function start(profile = PROFILE, { plugins = ["customRPC"], settings, files, crashed, set } = {}) {
    const x = makeActivities(), system = others(), rest = [];
    delete system["gateway.send"];   // as on every phone
    if (set) system["settings.component"] = { set };
    system.rest = new Proxy({}, { get: (_, name) => (...a) => { rest.push([name, ...a]); } });
    const p = await startPhone({ plugins, crashed, settings: { CustomRPC: { profiles: [].concat(profile), ...settings } }, system, discord: { ...makeDiscord().files, ...x.files, ...files } });
    const ctx = p.discord.ctx;
    let time = 1000000;
    ctx.__time = () => time;
    ctx.eval("Date.now = () => __time()");
    // Time goes by, on both sides.
    p.next = async (ms = 0) => { time += ms; for (let i = 0; i < 4; i++) { p.tick(100); await p.settle(); p.discord.fire(ms); } };
    p.save = async (key, value) => { globalThis.__link.native.settingSet("CustomRPC", key, JSON.stringify(value)); p.host.from(0, "settings.component", "changed", JSON.stringify(["CustomRPC", key])); await p.next(); };
    const plugin = () => p.C.plugins.find(q => q.name === "CustomRPC");
    p.type = async changes => { await p.save("profiles", [{ ...PROFILE, ...changes }]); await p.C.runAs("CustomRPC", plugin().start, plugin()); await p.next(); };   // the editor calls setRpc
    x.updates = () => x.events.filter(e => e.type === "LOCAL_ACTIVITY_UPDATE");
    await p.next();
    return { p, x, rest, plugin };
}
const bad = p => [p.failed, p.reports.filter(r => !["running", "messages"].includes(r)), p.log.filter(l => l.startsWith("error"))];

{   // ---- shown, changed, off ----
    const { p, x, rest } = await start();
    check("it runs, and says how", [p.status("CustomRPC").state, p.status("CustomRPC").started, p.state("activity.own")], ["yes", true, "yes"]);
    check("not at once", x.now(), []);
    await p.next(3000);
    check("what the user typed, and nothing else", x.now(), [SHOWN]);
    await p.next(60000);
    p.C.pluginHooks; for (let i = 0; i < 5; i++) { globalThis.__native.requestRedraw?.(); await p.next(5000); }
    check("once: nothing repeats it", x.updates().length, 1);
    for (const state of ["c", "ch", "cha"]) { await p.type({ state }); await p.next(500); }
    check("while typing nothing goes out", x.updates().length, 1);
    await p.next(3000);
    check("then the last text, in one update", [x.updates().length, x.now()[0].state], [2, "cha"]);
    await p.type({ state: "more" });
    await p.next(3000);
    check("not again within 15 seconds", [x.updates().length, x.now()[0].state], [2, "cha"]);
    await p.next(15000);
    check("after them", x.now()[0].state, "more");
    await p.type({ state: "even more" });
    p.setPlugin("CustomRPC", false);
    await p.next();
    check("switched off: gone at once, and what was waiting too", x.now(), []);
    await p.next(60000);
    check("and it stays gone", [x.now(), x.updates().length], [[], 4]);
    check("nothing of it is logged, and Discord is asked for nothing", [p.log.some(l => /SECRET|Reading|chapter|book/.test(l)), rest], [false, []]);
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- the switch in its settings, no name, no profile ----
    const { p, x } = await start(PROFILE, { settings: { enablePresence: false } });
    await p.next(30000);
    check("not enabled", x.events, []);
    const y = await start({ ...PROFILE, appName: "" });
    await y.p.next(30000);
    check("no name", y.x.events, []);
    const z = await start([]);
    await z.p.next(30000);
    check("no profile", z.x.events, []);
}
{   // ---- signing out, another account, a new session ----
    const { p, x } = await start();
    await p.next(3000);
    x.dispatcher.dispatch({ type: "START_SESSION" });
    x.dispatcher.dispatch({ type: "CONNECTION_OPEN" });
    await p.next();
    check("a new session, where Discord forgets it: back once", [x.now(), x.updates().length], [[SHOWN], 2]);
    x.user = undefined;
    x.dispatcher.dispatch({ type: "LOGOUT" });
    await p.next();
    check("signed out: gone", x.now(), []);
    x.user = { id: "11" };
    x.dispatcher.dispatch({ type: "CONNECTION_OPEN" });
    await p.next(60000);
    check("another account doesn't get it", x.now(), []);
    x.dispatcher.dispatch({ type: "LOGOUT" });
    x.user = { id: "10" };
    x.dispatcher.dispatch({ type: "CONNECTION_OPEN" });
    await p.next();
    check("the same one does", x.now(), [SHOWN]);
}
{   // ---- signed out at the start ----
    const { p, x } = await start();
    x.user = undefined;
    await p.next(3000);
    check("nobody there: nothing", x.now(), []);
    x.user = { id: "10" };
    x.dispatcher.dispatch({ type: "CONNECTION_OPEN" });
    await p.next();
    check("signed in: shown", x.now(), [SHOWN]);
}
{   // ---- a crash that turned it off ----
    const { p, x } = await start(PROFILE, { crashed: ["CustomRPC"] });
    await p.next(60000);
    check("nothing is shown", [p.status("CustomRPC").started, x.events], [false, []]);
}
{   // ---- only what is typed, whatever the plugin says ----
    const { p, x, plugin } = await start();
    await p.next(3000);
    const say = async activity => { plugin().ownActivity = () => activity; globalThis.__native.requestRedraw(); await p.next(100); await p.next(20000); return x.now(); };
    const made = { name: "Reading", type: 3, application_id: "0" };
    for (const [what, more] of Object.entries({
        "a name": { name: "From elsewhere" }, "a text": { details: "Song I listen to" }, "an app": { application_id: "12345678901234567" }, "a link": { state_url: "https://elsewhere.com/" },
        "a button": { buttons: ["Look", "Mine"], metadata: { button_urls: ["https://example.com/", "https://example.com/"] } }, "a number": { party: { size: [1, 5] } }, "an object": { state: { a: 1 } }, "a list with it": { details: ["a book"] },
    })) check(`${what} that nobody typed: nothing is shown`, await say({ ...made, ...more }), []);
    check("an error: nothing, and only its kind is logged", [await say({ ...made, get state() { throw Error("SECRET"); } }), p.log.some(l => l.includes("SECRET")), p.log.some(l => /CustomRPC: Error, so it isn't shown/.test(l))], [[], false, true]);
    check("what isn't part of an activity stays out", await say({ ...made, session_id: "s", secrets: { join: "x" }, assets: { large_image: "https://x" }, party: { id: "p", size: [1, 4] }, emoji: { name: "x" } }), [{ type: 3, flags: 1, name: "Reading", application_id: "0", party: { size: [1, 4] } }]);
    check("a custom status isn't possible", (await say({ ...made, type: 4 }))[0].type, 0);
    check("when it began can be the time now", (await say({ ...made, timestamps: { start: 123456.7, end: "later" } }))[0].timestamps, { start: 123456 });
    check("a link that isn't one goes", Object.keys((await say({ ...made, state_url: "chapter 2" }))[0]).includes("state_url"), false);
    check("two buttons and one link: no buttons", (await say({ ...made, buttons: ["Look", "Reading"], metadata: { button_urls: ["https://example.com/"] } }))[0].buttons, undefined);
}
{   // ---- no other plugin ----
    const { p, x } = await start(PROFILE, { plugins: ["textReplace"] });
    const other = p.C.plugins.find(q => q.name === "TextReplace");
    other.ownActivity = () => ({ name: "Reading", type: 0 });
    globalThis.__native.requestRedraw();
    await p.next(100); await p.next(60000);
    check("another plugin's isn't even asked for", x.events, []);
}
{   // ---- pictures, and what connecting brings on desktop ----
    const { p, x, rest } = await start({ ...PROFILE, imageBig: "https://i.imgur.com/x.png", imageBigTooltip: "tip", imageSmall: "logo" });
    let said = 0;
    const { send } = globalThis.__link;
    globalThis.__link.send = (session, id, ...more) => { if (id === "activity.own") said++; return send(session, id, ...more); };
    p.C.flux("READY", JSON.stringify({ d: { user: { id: "10", username: "me" }, session_id: "x" } }));
    p.C.flux("USER_SETTINGS_PROTO_UPDATE", JSON.stringify({ d: { settings: { type: 1, proto: "" } } }));
    await p.next(3000);
    check("shown without the pictures, and Discord is asked for nothing", [x.now(), rest], [[SHOWN], []]);
    p.setPlugin("CustomRPC", false);
    await p.next();
    said = 0;
    for (let i = 0; i < 3; i++) { globalThis.__native.requestRedraw(); await p.next(100); }
    check("off: Discord's side isn't told again and again", said, 0);
}
{   // ---- long texts, a client that isn't asked nicely ----
    const { p, x } = await start({ ...PROFILE, details: "d".repeat(300), buttonOneText: "b".repeat(40) });
    await p.next(3000);
    check("cut to what Discord takes", [x.now()[0].details.length, x.now()[0].buttons[0].length], [128, 32]);
}
{   // ---- its settings on a phone ----
    const pages = {}, { p } = await start(PROFILE, { set: (name, tree) => { pages[name] = tree; } });
    p.host.from(0, "settings.component", "expanded", JSON.stringify(["CustomRPC", true]));
    for (let i = 0; i < 4; i++) { p.tick(300); await p.settle(); }
    const page = pages["setting:CustomRPC:config"] ?? "";
    check("the fields that work here, and nothing about pictures", [["Application Name", "Button1 Text", "Party Size", "Timestamp Mode"].every(l => page.includes(l)), /Image|Imgur/i.test(page)], [true, false]);
    ok("who sees it stands there too", page.includes("Everyone who can see your profile sees this."), page.slice(0, 300));
    ok("its page says who sees it, and that there are no pictures", /Everyone who can see your profile sees this.*no pictures/.test(p.status("CustomRPC").notes.join(" ")));
}
{   // ---- another Discord ----
    const q = await start(PROFILE, { files: { "stores/LocalActivityStore.tsx": () => ({ default: {} }) } });
    await q.p.next(30000);
    check("it says so, and doesn't run", [q.p.state("activity.own"), q.p.status("CustomRPC").started, q.x.events], ["missing", false, []]);
}
done();
