// Node test: AutoDNDWhilePlaying puts your status back also when Discord was closed or crashed during the game, or when the
// request for it failed, and never touches a status that you picked yourself meanwhile, on this computer or on another
// device. Discord is started anew over the same saved data; its server keeps the settings. At the end random orders.
// Run: node runtime/test/autodnd_restart_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const PLUGIN = "AutoDNDWhilePlaying";
const GAME = [{ type: 0, name: "Moth Hunt", application_id: "100000000000000001" }];
let now = 1_700_000_000_000, saved, on, C;
Date.now = () => now;
bootCinder({ now: () => now, pluginEnabled: () => false });
const { statusOf, timesOf, withStatus } = await bundle("plugins/autoDndWhilePlaying/index.tsx");
// The server: the status setting of each account, as you or the plugin left it, and its changes by the plugin.
let ownTime = false;   // the server writes its own time into each change, and tells of it before it answers
let account = "1", network = "fine", said = true;   // network: "fine", "gone", "no answer" (the change gets there)
const server = {}, writes = [];
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
const wait = async ms => { for (const end = now + ms; now < end;) { now = Math.min(end, now + 1000); C.tick(); await flush(); } };
const created = at => { let n = at; const o = []; while (n > 127) { o.push(n % 128 | 128); n = Math.floor(n / 128); } const v = [8, ...o, n]; return [5 << 3 | 2, v.length, ...v]; };

async function start(play = []) {   // Discord starts, signs in and sends its first presence
    on = true;
    C = bootCinder({
        now: () => now, pluginEnabled: name => name === PLUGIN && on, dataLoad: () => saved, dataSave: text => { saved = text; },
        rest: (id, method, url, body) => {
            const mine = server[account];
            if (network !== "gone" && method === "PATCH") {
                writes.push(statusOf(JSON.parse(body).settings));
                mine.settings = JSON.parse(body).settings;
                if (ownTime) mine.settings = withStatus(mine.settings, statusOf(mine.settings), timesOf(mine.settings).expires, created(now + 7));
                if (said) echo();
            }
            const answer = url === "/users/@me" ? { id: account } : { settings: mine.settings };
            const fine = network === "fine" || network === "no answer" && method === "GET";
            setImmediate(() => globalThis.__cinderRestDone(id, fine ? "200" : "0", fine ? JSON.stringify(answer) : "", fine ? "" : "no network"));
            return true;
        },
    }, { allowErrors: /Failed to (ask Discord|set status)/ });
    await bundle("plugins/autoDndWhilePlaying/index.tsx");
    C.sync();
    await flush();
    await signIn(play);
}
const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const ready = (whole = true) => event("READY", { user: { id: account }, guilds: [], ...(whole ? { user_settings_proto: server[account].settings } : {}) });
const presence = (activities, op = 3) => {
    const p = { status: statusOf(server[account].settings), since: 0, activities, afk: false };
    C.intercept(`send:${op}`, JSON.stringify({ op, d: op === 2 ? { token: "t", presence: p } : p }));
};
async function signIn(play = [], whole) { presence([], 2); ready(whole); if (play.length) presence(play); await flush(); }
const echo = () => event("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 1, proto: server[account].settings }, partial: true });
// You pick a status. at: when, as the client says that writes it (0: it doesn't). Here Discord tells of it, unless it isn't there.
function pick(status, { here = true, at = now, until = 0, who = account } = {}) {
    server[who] = { settings: withStatus("", status, until, at ? created(at) : []) };
    if (here) echo();
}
const status = () => statusOf(server[account].settings);
const wrote = () => writes.splice(0);
// A new day: you are on `was`, a game starts, and the status goes to Do Not Disturb.
async function plays(was = "online", more) {
    saved = undefined; network = "fine"; said = true; account = "1";
    for (const id in server) delete server[id];
    pick(was, { here: false, at: now - 60_000, ...more });
    await start(GAME);
    await wait(3000);
    return wrote();
}
const ends = async (ms = 3000) => { presence([]); await wait(ms); };

// ---- Discord goes away while the game runs
const soon = now + 3_600_000;
check("a game: dnd", await plays("idle", { until: soon }), ["dnd"]);
await start();
await wait(19_000);
check("Discord starts again, and the game is over: Discord gets a moment to find one", wrote(), []);
await wait(2000);
check("... then idle is back, until when and since when it was set", [wrote(), timesOf(server[1].settings)], [["idle"], { expires: soon, created: created(now - 84_000) }]);
await start(); await wait(60_000);
check("... once", wrote(), []);

await plays();
await start();
await wait(5000); presence(GAME); await wait(60_000);
check("the game still runs: nothing changes", [wrote(), status()], [[], "dnd"]);
await ends();
check("... and online is back after it", wrote(), ["online"]);

await plays();
await start(); await wait(5000); presence(GAME); await wait(5000); await start(); await wait(25_000);
check("Discord goes away twice", wrote(), ["online"]);

for (const whole of [true, false]) for (const [what, status_, how] of [
    ["idle picked on another device", "idle", {}], ["dnd picked on another device", "dnd", {}],
    ["dnd picked where nobody says when", "dnd", { at: 0 }], ["dnd for an hour", "dnd", { until: now + 9e6 }],
]) {
    await plays();
    now += 60_000;
    pick(status_, { here: false, ...how });
    await start();
    if (!whole) await signIn([], false);   // READY without the settings: they are asked for
    await wait(60_000);
    check(`${what} while Discord was closed${whole ? "" : ", READY doesn't say so"}: kept`, [wrote(), status()], [[], status_]);
    presence(GAME); await wait(3000); await ends();
    check("... and it is what the next game starts from", wrote(), status_ === "dnd" ? [] : ["dnd", status_]);
}

await plays();
account = "2"; pick("idle", { here: false });
await start(); await wait(60_000);
check("another account signs in: nothing is put back on it", wrote(), []);
account = "1"; await signIn(); await wait(21_000);
check("... the first one again: its own status", [wrote(), status(), statusOf(server[2].settings)], [["online"], "online", "idle"]);

await plays();
await start(); on = false; C.sync(); await flush();
check("switched off right after the start: back at once", wrote(), ["online"]);
await plays(); now += 1000; pick("dnd", { here: false }); await start(); on = false; C.sync(); await flush();
check("... but not when you picked it yourself", wrote(), []);

// ---- a server that has its own time for a change
ownTime = true;
await plays("idle"); await wait(60_000); await ends();
check("the server writes its own time: idle is back after the game", [wrote(), status()], [["idle"], "idle"]);
await plays("idle"); await start(); await wait(21_000);
check("... also when Discord went away meanwhile", [wrote(), status()], [["idle"], "idle"]);
await plays("idle"); now += 60_000; pick("dnd"); await ends();
check("... but not when you picked Do Not Disturb yourself since", [wrote(), status()], [[], "dnd"]);
ownTime = false;

// ---- a request fails
await plays(); network = "gone"; await ends();
event("RESUMED", {}); await wait(4000);
check("no network as the game ends: dnd", [wrote(), status()], [[], "dnd"]);
network = "fine"; event("RESUMED", {}); await wait(3000);
check("... connected again with the same session: online is back", wrote(), ["online"]);

await plays(); network = "gone"; await ends(1_000_000);
network = "fine"; await wait(600_000);
check("nobody says that requests work again: it is tried every ten minutes at least", wrote(), ["online"]);
await wait(3_600_000);
check("... and not again", wrote(), []);

for (const [what, to] of [["idle", "idle"], ["dnd again", "dnd"]]) {
    await plays(); network = "gone"; await ends(); pick(to); network = "fine";
    event("RESUMED", {}); await wait(3_600_000);
    check(`you pick ${what} before it works: kept`, [wrote(), status()], [[], to]);
}
await plays(); pick("dnd", { until: now + 9e6 }); await ends(60_000);
check("you pick dnd for an hour during the game: kept after it", [wrote(), status()], [[], "dnd"]);

pick("online"); network = "gone"; presence(GAME); await wait(3000); pick("idle"); network = "fine"; await wait(3_600_000);
check("the game's status couldn't be set, and you picked idle since: kept", [wrote(), status()], [[], "idle"]);
await ends();
check("... also after it", wrote(), []);

for (const told of [true, false]) {
    await plays("online"); await ends(); wrote();
    network = "no answer"; said = told; presence(GAME); await wait(3000); network = "fine";
    check(`dnd gets there, its answer doesn't${told ? "" : ", and nothing says so"}`, wrote(), ["dnd"]);
    await wait(20_000); wrote(); await ends(30_000);
    check("... after the game online is back", [wrote(), status()], [["online"], "online"]);
}
await plays(); network = "no answer"; await ends(); network = "fine"; await wait(3_600_000);
check("online gets there, its answer doesn't: that's it", [wrote(), status()], [["online"], "online"]);

// ---- any order of all of that: a status you picked is only ever changed for a game that began after it, and once no game
// runs and requests work, you have your own one
let seed = 7;
const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const wrong = [];
for (let round = 0; round < 25; round++) {
    await plays(); await wait(1000);
    let yours = "online", picked = now - 60_000, began = now - 4000, game = true;
    const steps = [];
    const look = () => {
        for (const to of wrote()) if (to !== "dnd" && to !== yours) wrong.push(`round ${round}: ${to} in place of ${yours} (${steps})`);
        else if (to === "dnd" && picked > began + 3000) wrong.push(`round ${round}: ${yours}, picked during the game, changed (${steps})`);
    };
    for (let i = 0; i < 12; i++) {
        const step = random(8);
        steps.push(["game", "picks", "away", "network", "restart", "resume", "sign-in", "wait"][step]);
        if (step === 0) { game = !game; if (game) began = now; presence(game ? GAME : []); }
        else if (step === 1 || step === 2) {
            yours = ["online", "idle", "dnd"][random(3)]; picked = now;
            if (step === 1) pick(yours);
            else {   // on another device, while Discord is closed
                pick(yours, { here: false });
                await start(game ? GAME : []); if (game) began = now;
            }
        } else if (step === 3) network = ["fine", "gone", "no answer"][random(3)];
        else if (step === 4) { await start(game ? GAME : []); if (game) began = now; }
        else if (step === 5) event("RESUMED", {});
        else if (step === 6) await signIn(game ? GAME : [], random(2) === 0);
        await wait([500, 2000, 4000, 30_000][random(4)]);
        look();
    }
    steps.push("end");
    network = "fine"; presence([]); await wait(1_300_000); look();
    if (status() !== yours) wrong.push(`round ${round}: ${status()} at the end, not ${yours} (${steps})`);
}
check("25 random orders: your own status is kept and comes back", wrong, []);
done();
