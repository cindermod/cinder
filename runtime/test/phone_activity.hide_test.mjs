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
    const changes = x.changes;
    await p.set("GameActivityToggle", "unrelated", 1);
    check("an option that changes no answer: Discord hears nothing", x.changes, changes);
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
    check("not before 5 seconds", names(x.sent.activities), ["Custom Status"]);
    p.discord.fire(5000);
    check("then Discord's own, the very same, and it is counted", [x.sent.activities === news, p.reports.includes("activity-late")], [true, true]);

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
    waiting.f("activity.hide", "wanted", "[true]");
    globalThis.__link.send = (session, id, name, args) => { waiting.f(id, name, args); };
    p.discord.fire(500);
    await p.next();
    check("whatever comes later still counts: no hidden game without an answer that says so", x.wire.at(-1), ["Custom Status", "Chess", "Spotify"]);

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
    check("an error in a plugin: Discord's own, and only its kind is logged", [(await now(a => { throw Error(a.name); })).length, p.log.splice(0).filter(l => l.startsWith("error"))], [2, ["error [host] activity.hide: GameActivityToggle: Error"]]);
    check("something else than yes", (await now(() => ({ name: "Mine" }))).length, 2);
    let out = await now(a => { a.name = "Mine"; a.type = 1; return false; });
    check("what it is given is a copy", [out.length, out.every((a, i) => a === x.local[i]), out[1].name], [2, true, "Spotify"]);
    x.set([STATUS, GAME]);
    own.hidesActivity = () => true;
    x.set([{ ...STATUS, name: "New Status" }, { ...GAME, name: "other" }]);
    await p.next();
    check("one that hides everything: your custom status stays", names(x.sent.activities), ["New Status"]);
    own.hidesActivity = hidesActivity;
    for (const [what, answer] of [["another list", '[{"name":"Mine"}]'], ["too many", "[true,true,true]"], ["no list", "true"], ["nothing", undefined]]) {
        p.answer = (session, id, name, args) => {
            if (name !== ":ask") return undefined;
            const [n] = JSON.parse(args);
            globalThis.__link.send(session, id, ":asked", `[${n},${answer ?? "null"}]`);
        };
        const list = [{ ...GAME, name: `game ${what}` }];
        x.set(list);
        await p.next();
        check(`${what} from the runtime: Discord's own, unchanged`, [x.sent.activities === list, p.reports.includes("activity")], [true, true]);
    }
    p.answer = () => undefined;
    const late = [{ ...GAME, name: "late" }];
    x.set(late);
    await p.next();
    check("no answer yet: not shown", names(x.sent.activities), []);
    p.discord.fire(500);
    await p.next();
    check("none at all: Discord's own", x.sent.activities === late, true);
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
    const q = await startPhone({ plugins: ["gameActivityToggle"], system: others(), discord: { ...makeDiscord().files, [STORE]: () => ({ default: { getActivities: () => [] } }) } });
    check("it says so, and the plugin doesn't run", [q.state("activity.hide"), q.status("GameActivityToggle").started], ["missing", false]);
}
{   // ---- the lines on the plugin's page ----
    const { p } = await start(["ignoreActivities"]);
    ok("what others see, and that a computer shows its own", /Others don.t see.*a computer/.test(p.status("IgnoreActivities").notes.join(" ")), p.status("IgnoreActivities").notes);
    check("the way desktop does it isn't missed", p.C.host.notes?.(p.C.plugins.find(q => q.name === "IgnoreActivities")) ?? [], []);
}
done();
