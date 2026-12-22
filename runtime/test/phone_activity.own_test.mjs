// CustomRPC on a phone, from its normal file: one activity, of what this account typed and nothing else, and gone at
// once (runtime/host/*/activity.own.js). Discord's dispatcher and stores are written anew after 359.0, as deep as
// Cinder looks.
import { own } from "../host/features/activity.own.js";
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const A = "10", B = "11";
const PROFILE = { id: "a", label: "SECRET-LABEL", appName: "Reading", details: "a book", state: "chapter 2", type: 3, detailsURL: "https://example.com/book", buttonOneText: "Look", buttonOneURL: "https://example.com/", partySize: 1, partyMaxSize: 4 };
const SHOWN = { type: 3, flags: 1, name: "Reading", application_id: "0", details: "a book", state: "chapter 2", details_url: "https://example.com/book", party: { size: [1, 4] }, buttons: ["Look"], metadata: { button_urls: ["https://example.com/"] } };

function makeActivities() {
    const x = { user: { id: A }, apps: {}, events: [] };
    const subscribers = {}, queue = [];
    let busy = false;
    const dispatcher = {
        subscribe(type, f) { (subscribers[type] ??= []).push(f); },
        dispatch(action) {
            queue.push(action);
            if (busy) return;
            busy = true;
            try {
                while (queue.length) {
                    const a = queue.shift();
                    x.events.push(a);
                    if (a.type === "START_SESSION") x.apps = {};
                    if (a.type === "LOCAL_ACTIVITY_UPDATE") { if (a.activity) x.apps[a.socketId] = a.activity; else delete x.apps[a.socketId]; }
                    for (const f of subscribers[a.type] ?? []) f(a);
                }
            } finally { busy = false; }
            x.look?.();   // once Discord is done with it
        },
    };
    x.files = { "stores/UserStore.tsx": () => ({ default: { getCurrentUser: () => x.user } }), "Dispatcher.tsx": () => ({ default: dispatcher }), "stores/LocalActivityStore.tsx": () => ({ default: { getActivities: () => Object.values(x.apps) } }) };
    x.now = () => Object.values(x.apps);
    x.updates = () => x.events.filter(e => e.type === "LOCAL_ACTIVITY_UPDATE");
    x.leave = () => { x.user = undefined; dispatcher.dispatch({ type: "LOGOUT" }); };
    // session: a new one, where Discord forgets the activities of apps.
    x.connect = (id, session = true) => { x.user = { id }; if (session) dispatcher.dispatch({ type: "START_SESSION" }); dispatcher.dispatch({ type: "CONNECTION_OPEN" }); };
    return Object.assign(x, { dispatcher });
}
async function start(profiles = PROFILE, { plugins = ["customRPC"], settings, files, crashed, set, user = { id: A } } = {}) {
    const x = makeActivities(), system = others(), rest = [];
    x.user = user;
    delete system["gateway.send"];   // as on every phone
    if (set) system["settings.component"] = { set };
    system.rest = new Proxy({}, { get: (_, name) => (...a) => { rest.push([name, ...a]); } });
    const accounts = profiles.accounts ?? { [A]: { profiles: [].concat(profiles) } };
    const p = await startPhone({ plugins, crashed, settings: { CustomRPC: { accounts, ...settings } }, system, discord: { ...makeDiscord().files, ...x.files, ...files } });
    let time = 1000000;
    p.discord.ctx.__time = () => time;
    p.discord.ctx.eval("Date.now = () => __time()");
    // Time goes by, on both sides.
    p.next = async (ms = 0) => { time += ms; for (let i = 0; i < 4; i++) { p.tick(100); await p.settle(); p.discord.fire(ms); } };
    p.save = async (key, value) => { globalThis.__link.native.settingSet("CustomRPC", key, JSON.stringify(value)); p.host.from(0, "settings.component", "changed", JSON.stringify(["CustomRPC", key])); await p.next(); };
    p.type = async (changes, id = A) => { accounts[id] = { profiles: [{ ...PROFILE, ...accounts[id]?.profiles?.[0], ...changes }] }; await p.save("accounts", accounts); };
    await p.next();
    return { p, x, rest, accounts };
}
const bad = p => [p.failed, p.reports.filter(r => !["running", "messages"].includes(r)), p.log.filter(l => l.startsWith("error"))];

{   // ---- shown, changed, off ----
    const { p, x, rest } = await start();
    check("it runs, and says how", [p.status("CustomRPC").state, p.status("CustomRPC").started, p.state("activity.own")], ["yes", true, "yes"]);
    check("not at once", x.now(), []);
    await p.next(3000);
    check("what the user typed, and nothing else", x.now(), [SHOWN]);
    await p.next(60000);
    for (let i = 0; i < 5; i++) { globalThis.__native.requestRedraw?.(); await p.next(5000); }
    check("once: nothing repeats it", x.updates().length, 1);
    for (const state of ["c", "ch", "cha"]) { await p.type({ state }); await p.next(500); }
    check("while typing the old one stays, and nothing goes out", [x.updates().length, x.now()[0].state], [1, "chapter 2"]);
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
    const quiet = async (...a) => { const { p, x } = await start(...a); await p.next(30000); return x.updates(); };
    check("not enabled, no name, no profile", [await quiet(PROFILE, { settings: { enablePresence: false } }), await quiet({ ...PROFILE, appName: "" }), await quiet([])], [[], [], []]);
    check("profiles that belong to no account are nobody's", await quiet({ accounts: {} }, { settings: { profiles: [PROFILE] } }), []);
    check("after a crash that turned it off", await quiet(PROFILE, { crashed: ["CustomRPC"] }), []);
    const { p, x } = await start();
    await p.next(3000);
    await p.save("enablePresence", false);
    check("its own switch: gone at once", x.now(), []);
}
{   // ---- accounts (#339, Astra) ----
    let { p, x } = await start();
    x.leave();
    x.connect(B);
    await p.next(60000);
    check("signed out before it was shown, then another account: nothing", [x.now(), x.updates()], [[], []]);
    x.leave();
    x.connect(A);
    await p.next(3000);
    check("the first one again: shown", x.now(), [SHOWN]);
    x.leave();
    check("signed out: gone at once", x.now(), []);

    ({ p, x } = await start());
    await p.next(3000);
    await p.type({ state: "new" });
    x.connect(B);   // without a word about signing out
    await p.next(60000);
    check("an edit that was waiting, then another account: nothing", x.now(), []);

    ({ p, x } = await start({ accounts: { [A]: { profiles: [PROFILE] }, [B]: { profiles: [{ ...PROFILE, appName: "B's own" }] } } }));
    await p.next(3000);
    x.leave(); x.connect(B);
    await p.next(20000);
    check("each account has its own", x.now().map(a => a.name), ["B's own"]);
    await p.type({ appName: "typed for A" }, A);
    await p.next(20000);
    check("a change of the other's isn't shown", x.now().map(a => a.name), ["B's own"]);

    ({ p, x } = await start());
    await p.next(3000);
    const count = x.updates().length;
    x.connect(A);
    x.connect(A, false);
    x.connect(A, false);
    await p.next(1000);
    check("a new session, where Discord forgets it: back", x.now(), [SHOWN]);
    await p.next(60000);
    check("connecting said three times: no more than once for each", x.updates().length - count <= 3, true);

    ({ p, x } = await start(PROFILE, { user: undefined }));
    x.user = undefined;
    await p.next(30000);
    check("nobody there", x.updates(), []);
    x.connect(A);
    await p.next(3000);
    check("then signed in", x.now(), [SHOWN]);
}
{   // ---- what the host makes of a profile (#339, Astra) ----
    const T = new Date(2026, 0, 2, 15, 30).getTime(), made = more => own({ id: "x", label: "private", appName: "Reading", ...more }, T);
    check("only the fields that are shown", made({ secret: "s", imageBig: "https://x/y.png", imageBigTooltip: "t", selected: true }), { type: 0, flags: 1, name: "Reading", application_id: "0" });
    check("no time that wasn't set", [made({ endTime: 5 }).timestamps, made({ timestampMode: 0, startTime: 5 }).timestamps, made({ timestampMode: 9 }).timestamps], [undefined, undefined, undefined]);
    check("the times that can be chosen", [1, 2, 3].map(timestampMode => made({ timestampMode, startTime: 5, endTime: 9 }).timestamps), [{ start: T }, { start: new Date(2026, 0, 2).getTime() }, { start: 5, end: 9 }]);
    check("buttons are pairs", [
        made({ buttonOneText: "One", buttonTwoURL: "https://two" }).buttons, made({ buttonOneURL: "https://one", buttonTwoText: "Two" }).buttons,
        made({ buttonTwoText: "Two", buttonTwoURL: "https://two" }), made({ buttonOneText: "One", buttonOneURL: "https://one", buttonTwoText: "Two", buttonTwoURL: "https://two" }).metadata,
    ], [undefined, undefined, { type: 0, flags: 1, name: "Reading", application_id: "0", buttons: ["Two"], metadata: { button_urls: ["https://two"] } }, { button_urls: ["https://one", "https://two"] }]);
    check("no custom status, no other kinds, a stream only for streaming", [made({ type: 4 }).type, made({ type: 99 }).type, made({ streamLink: "https://twitch.tv/x" }).url, made({ type: 1, streamLink: "https://twitch.tv/x" }).url], [0, 0, undefined, "https://twitch.tv/x"]);
    check("links are links, ids are ids", [made({ stateURL: "javascript:x" }).state_url, made({ appID: "12" }).application_id, made({ appID: "12345678901234567" }).application_id], [undefined, "0", "12345678901234567"]);
    check("cut to what Discord takes", [made({ details: "d".repeat(300) }).details.length, made({ buttonOneText: "b".repeat(40), buttonOneURL: "https://one" }).buttons[0].length], [128, 32]);
    check("half a party, and things that aren't text", [made({ partySize: 1 }).party, made({ details: { a: 1 }, state: ["x"] }).details], [undefined, undefined]);
    const { p, x } = await start({ accounts: { [A]: { selectedProfileId: "b", profiles: [{ ...PROFILE, id: "a", details: "not selected" }, { id: "b", label: "private", appName: "Selected" }] } } });
    await p.next(3000);
    check("the selected profile, and nothing of another one or of its label", x.now(), [{ type: 0, flags: 1, name: "Selected", application_id: "0" }]);
}
{   // ---- no plugin has a say in it ----
    const { p, x } = await start(PROFILE, { plugins: ["customRPC", "textReplace"] });
    for (const q of p.C.plugins) q.ownActivity = () => ({ name: "From elsewhere", type: 0 });
    globalThis.__native.requestRedraw();
    await p.next(100); await p.next(60000);
    check("what a plugin answers, this one too, isn't even asked for", x.now(), [SHOWN]);
    const other = await start(PROFILE, { plugins: ["textReplace"] });
    await other.p.next(60000);
    check("without CustomRPC there is nothing", other.x.updates(), []);
}
{   // ---- its settings on a phone ----
    const pages = {}, { p, x } = await start(PROFILE, { set: (name, tree) => { pages[name] = tree; } });
    const { UserStore } = p.shim("@webpack/common");
    p.C.flux("READY", JSON.stringify({ d: { user: { id: A, username: "me" }, session_id: "x" } }));
    p.host.from(0, "settings.component", "expanded", JSON.stringify(["CustomRPC", true]));
    const draw = async () => { for (let i = 0; i < 4; i++) { p.tick(300); await p.settle(); } return pages["setting:CustomRPC:config"] ?? ""; };
    let page = await draw();
    check("the fields that work here, and nothing about pictures", [["Application Name", "Button1 Text", "Party Size", "Timestamp Mode"].every(l => page.includes(l)), /Image|Imgur/i.test(page), UserStore.getCurrentUser()?.id], [true, false, A]);
    ok("who sees it stands there too", page.includes("Everyone who can see your profile sees this."), page.slice(0, 300));
    ok("this account's text is in the editor", page.includes("a book"));
    p.C.flux("READY", JSON.stringify({ d: { user: { id: B, username: "other" }, session_id: "y" } }));
    x.connect(B);
    globalThis.__cinder.uiSchedule?.(true);
    page = await draw();
    ok("another account doesn't see it there", !page.includes("a book") && !page.includes("SECRET-LABEL"), page.slice(0, 200));
    ok("its page says who sees it, and that each account has its own", /Everyone who can see your profile sees this.*Each account.*no pictures/.test(p.status("CustomRPC").notes.join(" ")));
}
{   // ---- at random: accounts, sessions and edits while an update is on its way ----
    // Each account types its own name into its texts. Whatever arrives late and in any order: what is shown is always
    // of the account that is signed in, and in the end the last thing it typed.
    const SEEDS = Number(process.env.SEEDS ?? 25), STEPS = 120, wrong = [];
    let shown = 0;
    for (let seed = 1; seed <= SEEDS && !wrong.length; seed++) {
        let state = seed;
        const random = n => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) % n; };
        const { p, x } = await start({ accounts: { [A]: { profiles: [{ id: "a", appName: "by 10: 0" }] } } });
        const typed = { [A]: 0, [B]: undefined }, way = [];
        let on = true;
        const { send } = globalThis.__link;
        globalThis.__link.send = (session, id, ...more) => id === "activity.own" ? void way.push([session, id, ...more]) : send(session, id, ...more);
        x.look = () => { for (const a of x.now()) { shown++; if (!x.user || !a.name.startsWith(`by ${x.user.id}:`)) wrong.push([seed, "on the wrong account", a.name, x.user?.id ?? null]); } };
        const accounts = { [A]: { profiles: [{ id: "a", appName: "by 10: 0" }] } };
        for (let step = 0; step < STEPS; step++) {
            const what = random(12), id = x.user?.id;
            if (what < 3 && id) { typed[id] = step + 1; accounts[id] = { profiles: [{ id: "a", appName: `by ${id}: ${step + 1}` }] }; await p.save("accounts", accounts); }
            else if (what === 3) x.leave();
            else if (what === 4) x.connect(random(2) ? A : B);
            else if (what === 5 && id) x.connect(id, !random(2));
            else if (what === 6 && random(3) === 0) { on = !on; p.setPlugin("CustomRPC", on); }
            else if (what < 9 && way.length) { send(...way.splice(random(way.length), 1)[0]); await p.settle(); }
            else await p.next([100, 3000, 15000][random(3)]);
            x.look();
        }
        if (!x.user) x.connect(A);
        for (let i = 0; i < 8; i++) { await p.next(100); while (way.length) { send(...way.shift()); await p.settle(); } await p.next(15000); }
        const id = x.user.id, want = on && typed[id] !== undefined ? [`by ${id}: ${typed[id]}`] : [];
        if (x.now().map(a => a.name).join() !== want.join()) wrong.push([seed, "at the end", x.now().map(a => a.name), want]);
        if (p.failed.length) wrong.push([seed, p.failed]);
    }
    check(`${SEEDS} times ${STEPS} steps: never on another account, and the last text at the end`, wrong.slice(0, 3), []);
    ok("and there was something to see", shown > 200, shown);
}
{   // ---- another Discord ----
    const q = await start(PROFILE, { files: { "stores/LocalActivityStore.tsx": () => ({ default: {} }) } });
    await q.p.next(30000);
    check("it says so, and doesn't run", [q.p.state("activity.own"), q.p.status("CustomRPC").started, q.x.events], ["missing", false, []]);
}
done();
