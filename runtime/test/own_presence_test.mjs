// Node test: a presence update of Cinder's own (@api/Gateway refreshPresence, js/cinder.js): the presence Phoenix sent last
// goes through every plugin's gatewaySend handler again, soon after something changed. The core (core/own_presence.h,
// test/own_presence_test.cpp) is a stand-in here. Made-up names.
// Run: node runtime/test/own_presence_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000, can = true, answer = 0, turn = 7, base = null;
const stored = new Map(), enabled = new Set(), sent = [], toasts = [], logs = [];
const C = bootCinder({
    now: () => now, pluginEnabled: name => enabled.has(name), log: (level, text) => logs.push(text),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    toast: text => !!toasts.push(text),
    canSendPresence: () => can,
    ownPresence: () => base && { frame: JSON.stringify({ op: 3, d: base }), turn },
    sendPresence: (t, frame) => { sent.push([t, JSON.parse(frame)]); return typeof answer === "function" ? answer() : answer; },
}, { allowErrors: /gateway send:3/ });
const [{ default: Ignore }, { refreshPresence, canRefreshPresence, addGatewaySendInterceptor }] = await bundle(["plugins/ignoreActivities", "@api/Gateway"]);

const game = { type: 0, name: "Chess" };
const phoenix = { status: "online", since: 0, activities: [game], afk: false };
const after = ms => { now += ms; const next = C.tick(); return [sent.splice(0).map(([t, f]) => [t, f.op, f.d.status, f.d.activities.map(a => a.name).join()]), next]; };
const only = (...names) => { enabled.clear(); for (const n of names) enabled.add(n); C.sync(); };
let song = "One", asked = 0;
C.definePlugin({
    name: "Song", description: "d", authors: [], settings: C.definePluginSettings({ loud: { type: 3, default: false, description: "d" } }),
    gatewaySend: { PRESENCE_UPDATE(d) { asked++; return song ? { ...d, activities: [...d.activities, { type: 2, name: song }] } : undefined; } },
});
C.definePlugin({ name: "Other", description: "d", authors: [], settings: C.definePluginSettings({ loud: { type: 3, default: false, description: "d" } }), gatewaySend: { VOICE_STATE_UPDATE() { } } });

check("this core can", canRefreshPresence(), true);
only("Song", "Other");
check("a plugin starts before the sign-in: nothing to send yet", after(300), [[], -1]);
base = phoenix;
C.presenceUp();
check("signed in: not at once", after(299), [[], 1]);
check("... but soon, with what the plugin adds", after(1), [[[7, 3, "online", "Chess,One"]], -1]);
check("nothing more by itself", after(60000), [[], -1]);

song = "Two"; asked = 0;
check("a new song", [refreshPresence(), refreshPresence(), refreshPresence()], [true, true, true]);
check("... three calls, one update", [after(300), asked], [[[[7, 3, "online", "Chess,Two"]], -1], 1]);
song = "";
refreshPresence();
check("the music stops: Phoenix's own presence", after(300), [[[7, 3, "online", "Chess"]], -1]);
song = "Three";
C.plugins.find(p => p.name === "Song").settings.store.loud = true;
check("an option of the plugin changes", after(300)[0].length, 1);
C.settingChanged("Song", "loud");
check("... on the settings page too", after(300)[0].length, 1);
C.plugins.find(p => p.name === "Other").settings.store.loud = true;
C.settingChanged("Other", "loud");
check("one of a plugin that changes no presence: nothing", after(300), [[], -1]);

answer = 12000;
refreshPresence();
check("too many in a short time: comes back when there is room", after(300), [[[7, 3, "online", "Chess,Three"]], 12000]);
song = "Four"; answer = 0;
refreshPresence();
check("... not sooner", after(11999), [[], 1]);
check("... with what is new by then", after(1), [[[7, 3, "online", "Chess,Four"]], -1]);
answer = -1;
refreshPresence();
check("Phoenix sent one meanwhile: again", after(300)[0].length, 1);
answer = 0; turn = 8;
check("... from that one", after(300), [[[8, 3, "online", "Chess,Four"]], -1]);
answer = -2;
refreshPresence();
check("what the plugins made can't be sent: not again and again", [after(300)[0].length, after(60000), logs.some(l => l.includes("can't be sent"))], [1, [[], -1], true]);
answer = 0;
base = null;
refreshPresence();
check("two accounts, or signing in: waits", after(300), [[], -1]);
base = phoenix;
C.presenceUp();
check("... and goes on when that is over", after(300)[0], [[8, 3, "online", "Chess,Four"]]);

// a plugin that protects what others see
only("Song", "Other", "IgnoreActivities");
after(300);
Ignore.settings.store.ignorePlaying = true;
check("games ignored from now on", after(300)[0], [[8, 3, "online", "Four"]]);
only("Song", "Other");
check("... turned off again", after(300)[0], [[8, 3, "online", "Chess,Four"]]);
enabled.add("IgnoreActivities");   // on, but not started yet
refreshPresence();
check("it is on and hasn't started: no activity at all", after(300)[0], [[8, 3, "online", ""]]);
C.presenceHeld();
check("... and nothing is said, as the rest comes when it has", toasts, []);
C.sync();
check("... and does", after(300)[0], [[8, 3, "online", "Four"]]);
C.presenceHeld("1");
check("one that went while the plugins started, told once they have: nothing is said either", [toasts, logs.some(l => l.includes("IgnoreActivities hadn't started; the activities"))], [[], true]);
const real = Ignore.gatewaySend.PRESENCE_UPDATE;
Ignore.gatewaySend.PRESENCE_UPDATE = () => { throw new Error("boom"); };
refreshPresence();
check("it fails: no activity at all", after(300)[0], [[8, 3, "online", ""]]);
C.presenceHeld();
check("... which is said", toasts.length, 1);
Ignore.gatewaySend.PRESENCE_UPDATE = real;

only("Song");
after(300);
asked = 0;
const stop = addGatewaySendInterceptor(3, () => { refreshPresence(); });
refreshPresence();
check("a handler that asks for one: no endless round", [after(300)[1], after(60000), asked], [-1, [[], -1], 1]);
stop();
only();
check("the last plugin stops: Phoenix's own", after(300)[0], [[8, 3, "online", "Chess"]]);
C.presenceUp();
check("nobody changes a presence: nothing is asked for", after(300), [[], -1]);

can = false;
only("Song");
check("a core that can't: false, and it never tries", [canRefreshPresence(), refreshPresence(), after(300)], [false, false, [[], -1]]);
done();
