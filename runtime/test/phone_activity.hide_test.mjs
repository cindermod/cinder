// GameActivityToggle and IgnoreActivities on a phone, from their normal files: what the account shows is always
// Discord's own list without some of it (runtime/host/*/activity.hide.js). Discord's store and what sends it are
// written anew after 359.0, as deep as Cinder looks.
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const STORE = "stores/SelfPresenceStore.tsx";
const GAME = { type: 0, name: "Chess", application_id: "11", details: "SECRET-MOVE" }, MUSIC = { type: 2, name: "Spotify", sync_id: "x", details: "SECRET-SONG" };
const STATUS = { type: 4, name: "Custom Status", state: "hello" }, WATCH = { type: 3, name: "Film", application_id: "12" };
const PC = { type: 0, name: "Pong", application_id: "13", from: "the computer" };

function makePresence() {
    const x = { local: [STATUS, GAME, MUSIC], remote: [], wire: [], status: "online" };
    let here = x.local, all = [...x.local], kept;
    const listeners = [];
    const store = Object.create({
        getLocalPresence: () => ({ status: x.status, since: 0, activities: here, afk: false }),
        getActivities: (remote = true) => remote ? all : here,
        getUnfilteredActivities: (remote = true) => remote ? all : here,
        emitChange() { x.changes = (x.changes ?? 0) + 1; for (const f of listeners) f(); },
    });
    // LocalPresenceStateManager: sends when a part of the presence is another one than before.
    const update = () => {
        const now = store.getLocalPresence();
        if (kept && Object.keys(now).every(k => now[k] === kept[k])) return;
        kept = now;
        x.sent0 = () => now;
        x.wire.push(now.activities.map(a => a.name));
        x.sent = now;
    };
    x.set = (local, remote = x.remote) => { x.local = here = local; x.remote = remote; all = [...local, ...remote]; store.emitChange(); };
    x.files = { [STORE]: () => ({ default: store }) };
    x.connect = () => { listeners.push(update); update(); };
    x.store = store;
    return x;
}
async function start(plugins, settings, { files, place } = {}) {
    const x = makePresence(), asks = [], system = others();
    delete system["gateway.send"];   // as on every phone
    Object.assign(x, place);
    const p = await startPhone({ plugins, settings, system, discord: { ...makeDiscord().files, ...x.files, ...files } });
    const from = p.host.from;
    p.host.from = (...a) => { asks.push(a[3]); return p.answer ? p.answer(...a) : from(...a); };
    p.next = async () => { for (let i = 0; i < 4; i++) { p.tick(100); await p.settle(); } };
    p.set = async (plugin, option, value) => { globalThis.__link.native.settingSet(plugin, option, JSON.stringify(value)); p.host.from(0, "settings.component", "changed", JSON.stringify([plugin, option])); await p.next(); };
    await p.next();
    x.connect();
    return { p, x, asks };
}
const bad = p => [p.failed, p.reports.filter(r => !["running", "messages"].includes(r)), p.log.filter(l => l.startsWith("error"))];
const names = l => l.map(a => a.name);

{   // ---- without a plugin ----
    const { p, x, asks } = await start([]);
    x.set([GAME]);
    check("Discord's own list, the very same, and nobody is asked", [x.sent.activities === x.local, x.store.getActivities()[0] === GAME, asks.length, p.state("activity.hide")], [true, true, 0, "yes"]);
}
{   // ---- GameActivityToggle ----
    const { p, x, asks } = await start(["gameActivityToggle"]);
    check("it runs, and shows everything as long as nothing is switched off", [p.status("GameActivityToggle").state, p.status("GameActivityToggle").started, x.wire], ["yes", true, [["Custom Status", "Chess", "Spotify"]]]);
    await p.set("GameActivityToggle", "showCurrentGame", false);
    check("the game goes, in one update", x.wire.slice(1), [["Custom Status", "Spotify"]]);
    check("the rest are Discord's own objects", [x.sent.activities[0] === STATUS, x.sent.activities[1] === MUSIC], [true, true]);
    check("your own profile shows what others see", names(x.store.getActivities()), ["Custom Status", "Spotify"]);
    ok("Discord's other parts still know everything", x.store.getUnfilteredActivities().includes(GAME));
    await p.set("GameActivityToggle", "showSpotify", false);
    check("music too; the custom status is never touched", x.wire.at(-1), ["Custom Status"]);
    const before = x.wire.length;
    for (let i = 0; i < 5; i++) { x.store.emitChange(); globalThis.__native.requestRedraw?.(); await p.next(); }
    check("nothing changed: nothing is sent", x.wire.length, before);
    x.set([STATUS, WATCH, GAME]);
    await p.next();
    check("a new one is sent once it is known that it may be", x.wire.slice(before), [["Custom Status", "Film"]]);
    x.set([STATUS, WATCH, GAME], [PC]);
    check("what a computer shows is still there, on your profile too", names(x.store.getActivities()), ["Custom Status", "Film", "Pong"]);
    const both = [x.store.getActivities(), x.store.getActivities(false)];
    check("a list that didn't change is the same one, also when both are asked for in turn", [x.store.getActivities() === both[0], x.store.getActivities(false) === both[1]], [true, true]);
    const count = x.wire.length;
    await p.set("GameActivityToggle", "unrelated", 1);
    check("an option that changes no answer: nothing is sent", x.wire.length, count);
    p.setPlugin("GameActivityToggle", false);
    await p.next();
    check("switched off: Discord's own again", [x.wire.at(-1), x.sent.activities === x.local], [["Custom Status", "Film", "Chess"], true]);
    check("the plugins hear type, id and name, and nothing of what it is about", [asks.some(a => a.includes("SECRET")), p.log.some(l => /Chess|SECRET|Spotify/.test(l))], [false, false]);
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- IgnoreActivities ----
    const shows = async settings => { const { x } = await start(["ignoreActivities"], { IgnoreActivities: settings }); return x.wire.at(-1); };
    check("nothing chosen", await shows({}), ["Custom Status", "Chess", "Spotify"]);
    check("by type", await shows({ ignorePlaying: true }), ["Custom Status", "Spotify"]);
    check("by name", await shows({ ignoredNames: "spotify, x" }), ["Custom Status", "Chess"]);
    check("a list of exceptions", await shows({ ignorePlaying: true, idsList: "11" }), ["Custom Status", "Chess", "Spotify"]);
    check("a list of what is hidden", await shows({ listMode: 1, idsList: "11" }), ["Custom Status", "Spotify"]);
    const { p, x } = await start(["ignoreActivities", "gameActivityToggle"], { IgnoreActivities: { ignorePlaying: true }, GameActivityToggle: { showSpotify: false } });
    check("both plugins: each takes away what it wants", x.wire, [["Custom Status"]]);
    p.setPlugin("IgnoreActivities", false);
    await p.next();
    p.setPlugin("IgnoreActivities", true);
    await p.set("GameActivityToggle", "showCurrentGame", false);
    const first = p.C.plugins.find(q => typeof q.hidesActivity === "function"), real = first.hidesActivity;
    first.hidesActivity = a => { a.type = 9; return false; };
    x.set([STATUS, { ...GAME, name: "Go" }]);
    await p.next();
    check("the first can't mislead the next", [first.name, names(x.sent.activities)], ["IgnoreActivities", ["Custom Status"]]);
    first.hidesActivity = real;
    x.set([STATUS, GAME, MUSIC]);
    p.setPlugin("IgnoreActivities", false);
    await p.set("GameActivityToggle", "showCurrentGame", true);
    check("one of them off", x.wire.at(-1), ["Custom Status", "Chess"]);
}
{   // ---- the start: Discord connects before Cinder has said anything ----
    const early = async (plugins, settings, more = {}) => {
        const x = makePresence(), system = others(), started = [];
        delete system["gateway.send"];
        const p = await startPhone({ plugins, settings, system, ...more, discord: { ...makeDiscord().files, ...x.files,
            "modules/gateway/LocalPresenceStateManager.tsx": r => { r(STORE); x.connect(); started.push(names(x.store.getActivities())); return {}; } } });
        p.next = async () => { for (let i = 0; i < 4; i++) { p.tick(100); await p.settle(); } };
        await p.next();
        return { p, x, started };
    };
    let { p, x, started } = await early(["ignoreActivities"], { IgnoreActivities: { ignorePlaying: true } });
    check("only the status and the custom status go out, then what isn't hidden", x.wire, [["Custom Status"], ["Custom Status", "Spotify"]]);
    check("your profile shows the same", [started[0], names(x.store.getActivities())], [["Custom Status"], ["Custom Status", "Spotify"]]);
    check("the status itself is untouched", [x.sent.status, x.sent.since, x.sent.afk], ["online", 0, false]);
    const heard = x.changes;
    p.discord.fire(5000);
    await p.next();
    check("ready in time: nothing comes of the 5 seconds", [x.wire.length, x.changes, bad(p)], [2, heard, [[], [], []]]);

    ({ p, x } = await early(["gameActivityToggle"], {}));
    check("one that is on but hides nothing: the same, then everything", x.wire, [["Custom Status"], ["Custom Status", "Chess", "Spotify"]]);
    ({ p, x } = await early(["textReplace"], {}));
    check("neither is on: Discord's own from the first moment, once", [x.wire, x.sent.activities === x.local], [[["Custom Status", "Chess", "Spotify"]], true]);

    // Nothing comes from the runtime.
    const dead = { bridge: { connect: () => 1, state() { }, from() { }, post() { } } };
    ({ p, x } = await early(["ignoreActivities"], { IgnoreActivities: { ignorePlaying: true } }, dead));
    const news = [STATUS, WATCH];
    x.set(news);
    check("no answer: still nothing goes out, also nothing new", x.wire.every(w => w.join() === "Custom Status"), true);
    p.discord.fire(4999);
    check("5 seconds aren't over", p.reports.includes("activity-late"), false);
    for (let i = 0; i < 10; i++) p.discord.fire(5000);
    check("nor after them, for as long as it takes, and it is counted once", [names(x.sent.activities), p.reports.filter(w => w === "activity-late").length], [["Custom Status"], 1]);
    p.setPlugin("IgnoreActivities", false);
    p.discord.fire(5000);
    check("the way out works without the runtime: the plugin is switched off", x.sent.activities === news, true);
    p.setPlugin("IgnoreActivities", true);
    x.set([STATUS, WATCH, GAME]);
    check("switched on again, still without the runtime: held back again", names(x.sent.activities), ["Custom Status"]);
    p.setPlugin("IgnoreActivities", false);
    for (let i = 0; i < 2; i++) p.discord.fire(5000);
    check("and off", names(x.sent.activities), ["Custom Status", "Film", "Chess"]);
    const sofar = x.wire.length;
    for (let i = 0; i < 3; i++) p.discord.fire(5000);
    check("and then it is over", x.wire.length, sofar);

    let say;
    ({ p, x } = await early(["ignoreActivities"], {}, { bridge: { ...dead.bridge, receive: f => { say = f; } } }));
    say("activity.hide", "wanted", "[false]");
    await p.next();
    check("a plugin that is on but hasn't started yet: still nothing goes out", names(x.sent.activities), ["Custom Status"]);

    // Slow, and then there after all.
    const waiting = [];
    ({ p, x } = await early(["ignoreActivities"], { IgnoreActivities: { ignorePlaying: true } }, { bridge: { receive: f => { waiting.f = f; } } }));
    p.discord.fire(5000);
    await p.next();
    check("a line in Cinder's log, without what it is", p.log.filter(l => /5 seconds/.test(l)).map(l => [l.startsWith("warn"), /Chess|Spotify/.test(l)]), [[true, false]]);
    check("the plugin's page says it, and no other one", [p.status("IgnoreActivities").notes.at(-1), p.status("IgnoreActivities").notes.length], ["Cinder isn't answering, activities are held back", 2]);
    waiting.f("activity.hide", "wanted", "[true]");
    globalThis.__link.send = (session, id, name, args) => { waiting.f(id, name, args); };
    p.discord.fire(500);
    await p.next();
    check("without an answer nothing goes out, also now", x.wire.at(-1), ["Custom Status"]);

    ({ p, x } = await early(["ignoreActivities"], { IgnoreActivities: { ignorePlaying: true } }, { crashed: ["IgnoreActivities"] }));
    p.discord.fire(5000);
    await p.next();
    check("switched off by a crash: the user never did, so nothing goes out", [p.status("IgnoreActivities").started, x.wire], [false, [["Custom Status"]]]);
    check("and nobody says that Cinder was too slow", [p.reports.includes("activity-late"), p.log.some(l => /5 seconds/.test(l))], [false, false]);
    p.setPlugin("IgnoreActivities", false);
    p.discord.fire(5000);
    check("until the user switches it off", x.wire.at(-1), ["Custom Status", "Chess", "Spotify"]);
}
{   // ---- the host takes away and nothing else, whatever comes back ----
    const { p, x } = await start(["gameActivityToggle"], { GameActivityToggle: { showCurrentGame: false } });
    const own = p.C.plugins.find(q => q.name === "GameActivityToggle"), { hidesActivity } = own;
    const now = async f => { own.hidesActivity = f; x.set([{ ...GAME, name: `game ${Math.random()}` }, MUSIC]); await p.next(); return x.sent.activities; };
    check("an error in a plugin is no answer: that one isn't shown, and only the kind is logged", [names(await now(a => { if (a.type === 2) return false; throw Error(a.name); })), p.log.splice(0).filter(l => l.startsWith("error"))], [["Spotify"], ["error [host] activity.hide: GameActivityToggle: Error, so an activity isn't shown"]]);
    check("something else than yes", (await now(() => ({ name: "Mine" }))).length, 2);
    let out = await now(a => { a.name = "Mine"; a.type = 1; return false; });
    check("what it is given is a copy", [out.length, out.every((a, i) => a === x.local[i]), out[1].name], [2, true, "Spotify"]);
    x.set([STATUS, GAME]);
    own.hidesActivity = () => true;
    x.set([{ ...STATUS, name: "New Status" }, { ...GAME, name: "other" }]);
    await p.next();
    check("one that hides everything: your custom status stays", names(x.sent.activities), ["New Status"]);
    own.hidesActivity = hidesActivity;
    for (const [what, answer] of [["another list", '{"number":9e15,"hides":[{"name":"Mine"}]}'], ["too many", '{"number":9e15,"hides":[false,false,false]}'], ["no number", '{"hides":[false]}'], ["an old one", '{"number":1,"hides":[false]}'], ["no list", "true"], ["nothing", undefined]]) {
        const { p, x } = await start(["gameActivityToggle"]), { from } = p.host;
        p.host.from = (session, id, name, args) => {
            if (id !== "activity.hide" || name !== ":ask") return from(session, id, name, args);
            globalThis.__link.send(session, id, ":asked", `[${JSON.parse(args)[0]},${answer ?? "null"}]`);
        };
        const list = [STATUS, { ...GAME, name: `game ${what}` }];
        x.set(list);
        await p.next();
        const before = names(x.sent.activities);
        for (let i = 0; i < 4; i++) { p.discord.fire(5000); await p.next(); }
        check(`${what} from the runtime: not shown, for as long as it takes`, [before, names(x.sent.activities), p.reports.includes("activity-late")], [["Custom Status"], ["Custom Status"], true]);
    }
    {
        const { p, x } = await start(["gameActivityToggle"], { GameActivityToggle: { showCurrentGame: false } }), { from } = p.host;
        p.host.from = (session, id, name, args) => id === "activity.hide" && name === ":ask" ? undefined : from(session, id, name, args);
        x.set([STATUS, GAME, WATCH]);
        await p.next();
        for (let i = 0; i < 4; i++) { p.discord.fire(5000); await p.next(); }
        check("no answer about a film: it is held back, and so is the hidden game", x.wire.at(-1), ["Custom Status"]);
        check("one line about it, not one every 5 seconds, and one on its page", [p.log.filter(l => /5 seconds/.test(l)).length, p.status("GameActivityToggle").notes.at(-1)], [1, "Cinder isn't answering, activities are held back"]);
        p.host.from = from;
        for (let i = 0; i < 2; i++) { p.discord.fire(5000); await p.next(); }
        check("answers again: the film is shown, and the line is gone", [x.wire.at(-1), p.status("GameActivityToggle").notes.length], [["Custom Status", "Film"], 1]);
    }
}
{   // ---- the newest settings win, whatever comes when (#337, the reviewer's three cases) ----
    const held = async (...a) => {
        const s = await start(...a), late = [];
        // hold: what the runtime answers stays on its way until it is let go.
        const { send } = globalThis.__link;
        s.hold = false;
        globalThis.__link.send = (session, id, name, args) => id === "activity.hide" && name === ":asked" && s.hold ? void late.push([session, id, name, args]) : send(session, id, name, args);
        s.release = async () => { for (const m of late.splice(0)) send(...m); await s.p.next(); };
        return s;
    };
    let s = await held(["gameActivityToggle"]);
    const chess = [STATUS, { ...GAME, name: "Go" }];
    s.x.set([STATUS]);
    await s.p.next();
    s.hold = true;
    s.x.set(chess);
    await s.p.next();
    s.hold = false;
    await s.p.set("GameActivityToggle", "showCurrentGame", false);
    check("the answer for the new settings hides the game", names(s.x.sent.activities), ["Custom Status"]);
    await s.release();
    s.x.store.emitChange();
    await s.p.next();
    check("the older one that allowed it comes later: still hidden", [names(s.x.sent.activities), s.x.wire.some(w => w.includes("Go"))], [["Custom Status"], false]);

    // IgnoreActivities is off after a crash, the other one runs.
    const y = makePresence(), system = others();
    delete system["gateway.send"];
    const q = await startPhone({ plugins: ["ignoreActivities", "gameActivityToggle"], crashed: ["IgnoreActivities"], system, settings: { IgnoreActivities: { ignorePlaying: true }, GameActivityToggle: { showSpotify: false } },
        discord: { ...makeDiscord().files, ...y.files, "modules/gateway/LocalPresenceStateManager.tsx": r => { r(STORE); y.connect(); return {}; } } });
    const next = async () => { for (let i = 0; i < 4; i++) { q.tick(100); await q.settle(); } };
    for (let i = 0; i < 3; i++) { await next(); q.discord.fire(5000); }
    check("a plugin that runs doesn't end what another's crash holds back", [q.status("GameActivityToggle").started, q.status("IgnoreActivities").started, y.wire], [true, false, [["Custom Status"]]]);
    q.setPlugin("IgnoreActivities", false);
    await next(); q.discord.fire(5000); await next();
    check("once the user switches that one off, the other decides", y.wire.at(-1), ["Custom Status", "Chess"]);

    s = await start(["ignoreActivities"]);
    for (let i = 0; i < 53; i++) { s.x.set([STATUS, { ...GAME, name: `game ${i}` }]); await s.p.next(); }
    check("53 games, all allowed", s.x.wire.at(-1), ["Custom Status", "game 52"]);
    s.x.set([STATUS, GAME]);
    await s.p.next();
    await s.p.set("IgnoreActivities", "ignoredNames", "Chess");
    check("one that was allowed before is hidden with the new settings", s.x.wire.at(-1), ["Custom Status"]);
    s.x.set([STATUS]); await s.p.next();
    s.x.set([STATUS, { ...GAME }]); await s.p.next();
    check("also when it comes back", s.x.wire.at(-1), ["Custom Status"]);
    await s.p.set("IgnoreActivities", "ignoredNames", "");
    check("and shown once it may be", s.x.wire.at(-1), ["Custom Status", "Chess"]);
}
{   // ---- a plugin that is switched on, or that is just starting ----
    const { p, x } = await start(["gameActivityToggle"]);
    p.setPlugin("GameActivityToggle", false);
    await p.next();
    const count = x.wire.length;
    p.setPlugin("GameActivityToggle", true);
    await p.next();
    check("switched on: what is on show doesn't go away and come back", x.wire.length, count);
    await p.set("GameActivityToggle", "showCurrentGame", false);
    p.C.plugins.find(q => q.name === "GameActivityToggle").started = false;
    x.set([STATUS, { ...GAME, name: "Go" }]);
    await p.next();
    check("nobody there to ask: that isn't a yes", x.wire.at(-1), ["Custom Status"]);
}
{   // ---- at random: settings, plugins and activities change while messages are on their way ----
    // What the runtime says arrives late and in any order, and an answer sometimes never. Every list that goes out is
    // checked: what is new in it must be allowed by settings that arrived and are no older than the newest ones
    // announced, or both plugins are off.
    const SEEDS = Number(process.env.SEEDS ?? 12), STEPS = 150, wrong = [];
    let lists = 0, kept = 0;
    for (let seed = 1; seed <= SEEDS && !wrong.length; seed++) {
        let state = seed;
        const random = n => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) % n; };
        const { p, x } = await start(["gameActivityToggle", "ignoreActivities"]);
        const now = { game: true, music: true, names: "", toggle: true, ignore: true };
        const may = (a, s) => a.type === 4 || !(s.toggle && (a.type === 0 && !s.game || a.type === 2 && !s.music) || s.ignore && s.names.split(",").includes(a.name.toLowerCase()));
        const arrived = new Set(), said = new Map();   // number -> the settings it stands for
        let announced = -1, before = x.sent.activities, way = [];
        const { send } = globalThis.__link, numberOf = (name, args) => { const [a, b] = JSON.parse(args); return name === "wanted" ? b : b?.number; };
        globalThis.__link.send = (session, id, name, args) => {
            if (id !== "activity.hide") return send(session, id, name, args);
            const n = numberOf(name, args);
            if (n !== undefined && !said.has(n)) said.set(n, { ...now });
            way.push([session, id, name, args]);
        };
        const arrive = async i => { const m = way.splice(i, 1)[0], n = numberOf(m[2], m[3]); if (n !== undefined) arrived.add(n); if (m[2] === "wanted" && n > announced) announced = n; send(...m); await p.settle(); };
        const { push } = x.wire;
        x.wire.push = function (list) {
            lists++;
            const { activities } = x.sent0(), all = x.local, sets = [...arrived].filter(n => n >= announced).map(n => said.get(n));
            let at = -1;
            for (const a of activities) {
                const i = all.indexOf(a);
                if (i <= at) wrong.push([seed, "not Discord's own, in its order", a.name]);
                at = i;
                if (!before.some(b => b.name === a.name && b.type === a.type) && !(sets.some(set => may(a, set)) || !now.toggle && !now.ignore)) wrong.push([seed, "shown although it is hidden", a.name, sets]);
            }
            if (activities.length < all.length) kept++;
            before = activities;
            return push.call(this, list);
        };
        const change = async (plugin, option, value) => { globalThis.__link.native.settingSet(plugin, option, JSON.stringify(value)); p.host.from(0, "settings.component", "changed", JSON.stringify([plugin, option])); };
        for (let step = 0; step < STEPS; step++) {
            const what = random(12);
            if (what === 0) { now.game = !now.game; change("GameActivityToggle", "showCurrentGame", now.game); }
            else if (what === 1) { now.music = !now.music; change("GameActivityToggle", "showSpotify", now.music); }
            else if (what === 2) { now.names = ["", "chess", "chess,go", "spotify"][random(4)]; change("IgnoreActivities", "ignoredNames", now.names); }
            else if (what === 3) { const which = random(2) ? "toggle" : "ignore"; now[which] = !now[which]; p.setPlugin(which === "toggle" ? "GameActivityToggle" : "IgnoreActivities", now[which]); }
            else if (what < 6) x.set([STATUS, ["Chess", "Go", "Pong"].filter(() => random(3) === 0).map(name => ({ type: 0, name })), random(2) ? [{ type: 2, name: "Spotify" }] : []].flat());
            else if (what < 9 && way.length) await arrive(random(way.length));
            else if (what === 9) { const i = way.findIndex(m => m[2] === ":asked"); if (i >= 0) way.splice(i, 1); }
            else if (what === 10) p.discord.fire(random(4) ? 500 : 5000);
            else { p.tick(100); await p.settle(); }
        }
        // Everything arrives, and nothing changes any more.
        for (let i = 0; i < 8; i++) { p.tick(100); await p.settle(); while (way.length) await arrive(0); p.discord.fire(500); await p.settle(); }
        const want = x.local.filter(a => may(a, now)), got = x.store.getLocalPresence().activities;
        if (names(want).join() !== names(got).join()) wrong.push([seed, "at the end", names(want), names(got), now]);
        if (p.failed.length) wrong.push([seed, p.failed]);
    }
    check(`${SEEDS} times ${STEPS} steps: nothing hidden is ever shown anew, and the newest settings win at the end`, wrong.slice(0, 3), []);
    ok("and there was something to see", lists > 100 && kept > 40, [lists, kept]);
}
{   // ---- the comparison itself ----
    const { checked, onlyLess } = await import("../host/react-native/activity.hide.js");
    const [a, b, c] = [{ n: 1 }, { n: 2 }, { n: 3 }];
    check("less, the same, nothing", [onlyLess([a, b, c], [a, c]), onlyLess([a, b], [a, b]), onlyLess([a], [])], [true, true, true]);
    const all = [a, b];
    check("what goes out if a list isn't less: Discord's", [checked(all, [{ ...a }]) === all, checked(all, [c]) === all, checked(all, [b, a, c]) === all, checked(all, [b])], [true, true, true, [b]]);
    check("a copy, another order, one twice, one more", [onlyLess([a, b], [{ ...a }]), onlyLess([a, b], [b, a]), onlyLess([a, b], [a, a]), onlyLess([a], [a, b])], [false, false, false, false]);
}
{   // ---- another Discord ----
    const changed = async plugins => {
        const d = makeDiscord(), q = await startPhone({ plugins, system: others(), discord: { ...d.files, [STORE]: () => ({ default: { getActivities: () => [] } }) } });
        return { q, alerts: d.alerts };
    };
    const { q, alerts } = await changed(["gameActivityToggle"]);
    check("it says so, and the plugin doesn't run", [q.state("activity.hide"), q.status("GameActivityToggle").started], ["missing", false]);
    check("nothing can be held back there, so the user is told", alerts.map(a => [a.title, a.text.includes("GameActivityToggle")]), [["Not protected", true]]);
    check("nobody who has none of them on", (await changed([])).alerts, []);
}
{   // ---- switches that can't be read: in doubt they are on ----
    const x = makePresence(), p = await startPhone({ plugins: ["ignoreActivities"], system: others(), discord: { ...makeDiscord().files, ...x.files }, bridge: { isOn() { throw Error("no settings"); }, receive() { } } });
    x.connect();
    check("only the custom status goes out", x.wire, [["Custom Status"]]);
    check("without an error", p.failed, []);
}
{   // ---- the lines on the plugin's page ----
    const { p } = await start(["ignoreActivities"]);
    ok("what others see, and that a computer shows its own", /Others don.t see.*a computer/.test(p.status("IgnoreActivities").notes.join(" ")), p.status("IgnoreActivities").notes);
    check("the way desktop does it isn't missed", p.C.host.notes?.(p.C.plugins.find(q => q.name === "IgnoreActivities")) ?? [], []);
}
done();
