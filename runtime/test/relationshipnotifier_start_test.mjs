// RelationshipNotifier: who left while Discord was closed, told at the sign-in. Somebody the stores don't know is looked up at
// Discord first, and another account can sign in during that. Made-up names and ids.
// Run: node runtime/test/relationshipnotifier_start_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const user = (id, username) => ({ id, username });
const ann = user("11", "ann"), bob = user("12", "bob"), cem = user("13", "cem"), dan = user("14", "dan");

// Discord starts: account 1 had ann, bob and cem as friends and a request of ann's, account 2 had dan.
async function session(names, saved) {
    let data = saved ?? JSON.stringify({ VencordStore: {
        "relationship-notifier-friends-1": { friends: ["11", "12", "13"], requests: ["11"], ...(names && { names }) },
        "relationship-notifier-friends-2": { friends: ["14"], requests: [] },
    } });
    const said = [], asked = [];
    let now = 1000;
    const C = bootCinder({
        now: () => now, pluginEnabled: () => true, appFocused: () => false,
        settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
        dataLoad: () => data, dataSave: d => { data = d; },
        rest: (id, method, url) => { asked.push([id, url]); return true; },
        notify: (title, body) => said.push(body),
    });
    await bundle("plugins/relationshipNotifier/index.ts");
    C.sync();
    const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
    return {
        C, flux,
        signIn: async (id, friends) => {
            flux("READY", { user: user(id, "me" + id), session_id: "s" + id, users: [bob, cem, dan], relationships: friends.map(f => ({ id: f.id, type: 1 })), guilds: [] });
            await flush();
        },
        asked: () => asked.map(a => a[1]),
        answer: async () => { for (const [id] of asked.splice(0)) globalThis.__cinderRestDone(id, "200", JSON.stringify(ann), ""); await flush(); },
        refuse: async () => {
            for (const [id] of asked.splice(0)) globalThis.__cinderRestDone(id, "403", JSON.stringify({ code: 40001, message: "Unauthorized" }), "HTTP 403");
            await flush();
        },
        said: () => said.splice(0),
        pass: async ms => { for (const end = now + ms; now < end;) { now += 100; C.tick(); await flush(); } },
        data: () => data,
        // what is on disk, once DataStore has written it (250 ms after a change)
        kept: async () => { now += 1000; C.tick?.(); await flush(); return JSON.parse(data).VencordStore["relationship-notifier-friends-1"]; },
    };
}

let s = await session();
await s.signIn("1", [bob]);
check("somebody the stores don't know: looked up", [s.asked(), s.said()], [["/users/11"], []]);
await s.answer();
check("told, and the others after that one as well", s.said(),
    ["You are no longer friends with ann.", "You are no longer friends with cem.", "Friend request from ann has been revoked."]);

// Discord refuses the look-up (and then nobody is looked up for a while): told anyway, as the new lists are saved already.
// With the name saved at the last look, else the id.
s = await session({ 11: "ann" });
await s.signIn("1", [bob]);
await s.refuse();
check("refused: told with the saved name", s.said(),
    ["You are no longer friends with ann.", "You are no longer friends with cem.", "Friend request from ann has been revoked."]);
check("... and nothing asked again", s.asked(), []);
check("only on this PC, next to the lists: whoever is still in them, and nobody who left", await s.kept(), { friends: ["12"], requests: [], names: { 12: "bob" } });
s = await session();
await s.signIn("1", [bob]);
await s.refuse();
check("refused, and no name saved: the id", s.said(),
    ["You are no longer friends with 11.", "You are no longer friends with cem.", "Friend request from 11 has been revoked."]);
s.flux("RELATIONSHIP_REMOVE", { id: "12", type: 1 });
await flush();
check("removed while Discord is open, during the pause: told", s.said(), ["bob removed you as a friend."]);

s = await session();
await s.signIn("1", [bob]);
await s.signIn("2", [dan]);
await s.answer();
check("another account signed in during the look-up: nothing about the first one's friends", s.said(), []);

s = await session();
await s.signIn("1", [bob]);
await s.signIn("1", [bob]);
await s.answer();
check("the same one signed in again: told once", s.said().filter(t => t.includes("friends with")), ["You are no longer friends with ann.", "You are no longer friends with cem."]);

s.flux("RELATIONSHIP_REMOVE", { id: "12", type: 1 });
await flush();
check("removed while Discord is open: told", s.said(), ["bob removed you as a friend."]);
s.flux("RELATIONSHIP_REMOVE", { id: "12", type: 1 });
await s.signIn("2", [dan]);
check("... not to another account that signed in meanwhile", s.said(), []);

// The startup timer can fire after sign-in but before the full friend list arrives.
s = await session();
const steps = s.C.storeSteps("READY", {
    user: user("1", "me1"), session_id: "s1", users: [ann, bob, cem],
    guilds: [{ id: "50", channels: [] }], relationships: [{ id: "12", type: 1 }]
});
check("a READY slice remains", steps.next().done, false);
await s.pass(6000);
// The store can load favorite emoji during the wait, independently of friend lookups.
const duringReady = s.asked().filter(url => url !== "/users/@me/settings-proto/2");
check("no comparison in the middle of READY", [duringReady, s.said(), (await s.kept()).friends], [[], [], ["11", "12", "13"]]);
Array.from(steps);
s.C.dispatchFlux("CONNECTION_OPEN", { type: "CONNECTION_OPEN" });
await flush();
check("compared once at the end of READY", s.said(),
    ["You are no longer friends with ann.", "You are no longer friends with cem.", "Friend request from ann has been revoked."]);

const twoFriends = JSON.stringify({ VencordStore: {
    "relationship-notifier-friends-1": { friends: ["12", "13"], requests: [], names: { 12: "bob", 13: "cem" } }
} });
for (const [label, extra] of [
    ["absent", {}], ["partial", { relationships: [{ id: "12", type: 1 }], relationships_partial: true }],
    ["name only", { relationships: [{ id: "12", nickname: "bee" }] }], ["invalid", { relationships: [null] }]
]) {
    s = await session(undefined, twoFriends);
    if (label === "partial") await s.signIn("2", [dan]);
    s.flux("READY", { user: user("1", "me1"), users: [bob, cem], session_id: "s1", guilds: [], ...extra });
    await flush();
    s.flux("RELATIONSHIP_UPDATE", { id: "12", type: 1 });
    await s.pass(6000);
    check("incomplete friends list keeps the saved one " + label, [s.said(), (await s.kept()).friends], [[], ["12", "13"]]);
    await s.signIn("1", [bob]);
    check("complete friends list identifies a real removal " + label, s.said(), ["You are no longer friends with cem."]);
    await s.signIn("1", [bob]);
    check("that friend is only reported once " + label, s.said(), []);
}
s = await session(undefined, twoFriends);
s.flux("READY", { user: user("1", "me1"), users: [bob, cem], session_id: "s1", guilds: [], relationships_partial: true, relationships: [{ id: "12", type: 1 }] });
await flush();
s.flux("RELATIONSHIP_REMOVE", { id: "12", type: 1 });
await flush();
check("a confirmed removal updates just that friend", [s.said(), (await s.kept()).friends], [["bob removed you as a friend."], ["13"]]);
await s.signIn("1", []);
check("an explicit empty list settles the other friend", s.said(), ["You are no longer friends with cem."]);
s = await session(undefined, twoFriends);
s.flux("READY", { user: user("1", "me1"), users: [bob, cem], session_id: "s1", relationships: [{ id: "12", type: 1 }] });
await flush();
check("missing servers do not stop a complete friend comparison", s.said(), ["You are no longer friends with cem."]);

// Groups: Discord sends some of them only with READY_SUPPLEMENTAL. The plugin's own look, 5 seconds after its start, can fall
// in between.
const group = (id, name) => ({ id, type: 3, name, recipient_ids: ["12"] });
const tea = group("31", "Late tea"), choir = group("32", "Moth choir"), walk = group("33", "Lantern walk");
const nobody = JSON.stringify({ VencordStore: {} });
const ready = async private_channels => {
    s.flux("READY", { user: user("1", "me1"), session_id: "s1", users: [bob], relationships: [], guilds: [], private_channels });
    await flush();
};
const rest = async lazy_private_channels => { s.flux("READY_SUPPLEMENTAL", { guilds: [], lazy_private_channels }); await flush(); };
s = await session(undefined, nobody);
await ready([tea]);
await rest([choir]);
await s.pass(10_000);
check("groups at the first start: nothing to tell", s.said(), []);
s = await session(undefined, s.data());
await s.pass(4000);
await ready([tea]);
await s.pass(2000);
s.flux("CHANNEL_CREATE", walk);
await s.pass(1000);
check("a group that is still to come isn't told as lost", s.said(), []);
await rest([]);
check("... only once the rest is there", s.said(), ["You are no longer in the group Moth choir."]);
await s.pass(1000);
s = await session(undefined, s.data());
await ready([tea]);
await rest([]);
check("one that came in between is known the next time", s.said(), ["You are no longer in the group Lantern walk."]);

// A deletion when only part of the list has arrived must not overwrite
// the saved groups. The live removal has already been reported.
s = await session(undefined, nobody);
await ready([tea, choir]);
await rest([walk]);
await s.pass(1000);
const previous = s.data();
s = await session(undefined, previous);
await ready([tea]);
s.flux("CHANNEL_DELETE", tea);
await s.pass(1000);
check("the live removal is known immediately", s.said(), ["You were removed from the group Late tea."]);
await rest([walk]);
check("the missing group is still compared, the returning group is kept", s.said(), ["You are no longer in the group Moth choir."]);
await s.pass(1000);
await ready([]);
await rest([walk]);
check("neither removal is repeated", s.said(), []);
for (const mine of [false, true]) {
    s = await session(undefined, previous);
    await ready([tea]);
    if (mine) s.C.http("req:DELETE /channels/:id", "/channels/32", "0", "");
    s.flux("CHANNEL_DELETE", choir);
    await s.pass(1000);
    check("no live name for the group not yet seen " + mine, s.said(), []);
    await rest([walk]);
    check("a group known only from the saved list " + mine, s.said(), mine ? [] : ["You are no longer in the group Moth choir."]);
    await ready([tea]);
    await rest([walk]);
    check("the saved-only group is not repeated " + mine, s.said(), []);
}
for (const missing of [true, false]) {
    s = await session(undefined, previous);
    s.flux("READY", { user: user("1", "me1"), session_id: "s1", users: [bob], relationships: [], guilds: [],
        ...(missing ? {} : { partial: true, private_channels: [tea] }) });
    await flush();
    await rest([]);
    await s.pass(6000);
    check("an incomplete group list cannot report removals " + missing, s.said(), []);
    await ready([tea]);
    await rest([walk]);
    check("the next complete list still compares the old groups " + missing, s.said(), ["You are no longer in the group Moth choir."]);
}
for (const [label, extra] of [
    ["absent", {}], ["null", { lazy_private_channels: null }], ["invalid", { lazy_private_channels: {} }],
    ["unfinished", { lazy_private_channels: [null] }], ["partial", { partial: true, lazy_private_channels: [] }]
]) {
    s = await session(undefined, previous);
    await ready([tea]);
    s.flux("READY_SUPPLEMENTAL", { guilds: [], ...extra });
    await s.pass(6000);
    check("no loss on a supplemental list that is " + label, s.said(), []);
    await rest([walk]);
    check("the full list after " + label + " still compares the old groups", s.said(), ["You are no longer in the group Moth choir."]);
    await rest([]);
    check("the same comparison cannot run twice " + label, s.said(), []);
}
done();
