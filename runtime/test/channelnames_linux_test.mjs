// Node test: names in the channel list on Linux, where Discord keeps a text channel's row as it was built. So
// cinder.js remembers what each row of the open server got, asks these rows again when a plugin says that names
// changed, and has the rows built again only when one of them has another name now, at most once a second, and more rarely where that takes long. And
// ShowHiddenChannels puts no second lock on a channel whose icon has Discord's own.
// Run: node runtime/test/channelnames_linux_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const on = new Set(["TypingIndicator"]), stored = new Map();
let clock = 100000, told = [], redraws = 0, cost = 30;
const C = bootCinder({
    now: () => clock, pluginEnabled: name => on.has(name),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    channelListRows: () => 3, requestRedraw: () => { redraws++; }, namesUsed: bits => { told.push(bits); return cost; }, inject: () => true,
    iconMarker: path => `[${path || "dots"}]`, imageMarker: () => "", imageReady: () => false,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }),
});
globalThis.asked = [];
const [, { settings }] = await bundle(["plugins/typingIndicator", "plugins/showHiddenChannels", { ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Asked", channelListName(c) { globalThis.asked.push(c.id); } });
` }]);
C.sync();
check("told that names in the channel list are wanted", told.at(-1), 64);

const VIEW = String(1n << 10n), CONNECT = String(1n << 20n), BOTH = String(1n << 10n | 1n << 20n);
const deny = (id, what = VIEW) => ({ id, type: 0, allow: "0", deny: what });
const you = (denied, allow = "0") => ({ id: "1", type: 1, allow, deny: denied });
// What hides a voice channel, and whether Discord then draws a lock at it (looked at on 2.0.102204).
const voices = [
    ["@everyone can't see it", [deny("10")], true],
    ["@everyone can't connect", [deny("10", CONNECT), you(VIEW)], true],
    ["@everyone can't connect, you could", [deny("10", CONNECT), you(VIEW, CONNECT)], true],
    ["your role can't connect", [deny("70", BOTH)], true],
    ["you can't connect", [you(BOTH)], true],
    ["you only can't see it", [you(VIEW)], false],
];
const users = ["1", "2", "3"].map(id => ({ id, username: "u" + id, avatar: null }));
const guild = (id, permissions, channels, roles = []) => ({ id, name: "g" + id, owner_id: "9", roles: [{ id, permissions }, ...roles], channels });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: users[0], users, private_channels: [], relationships: [], merged_members: [[{ user_id: "1", roles: ["70"] }], [{ user_id: "1", roles: [] }]],
    guilds: [
        guild("10", BOTH, [
            { id: "20", type: 0, name: "hall", permission_overwrites: [] }, { id: "21", type: 0, name: "attic", permission_overwrites: [] },
            { id: "22", type: 0, name: "nobody", permission_overwrites: [deny("10")] }, { id: "23", type: 0, name: "not-the-role", permission_overwrites: [deny("70")] },
            { id: "24", type: 2, name: "Not you", permission_overwrites: [{ id: "1", type: 1, allow: "0", deny: VIEW }] },
            { id: "25", type: 2, name: "Role again", permission_overwrites: [{ id: "10", type: 0, allow: VIEW, deny: "0" }, deny("70")] },
            { id: "26", type: 0, name: "aged", nsfw: true, permission_overwrites: [deny("10")] }, { id: "27", type: 13, name: "Aged stage", nsfw: true, permission_overwrites: [deny("10")] },
            ...voices.flatMap(([, ows], i) => [[2, 0], [13, 0], [2, 1], [13, 1]].map(([type, nsfw], k) => ({ id: `4${i}${k}`, type, nsfw: !!nsfw, name: `v${i}${k}`, permission_overwrites: ows }))),
        ], [{ id: "70", permissions: "0" }]),
        guild("11", "0", [{ id: "30", type: 0, name: "all-shut", permission_overwrites: [] }, { id: "31", type: 0, name: "open", permission_overwrites: [{ id: "11", type: 0, allow: VIEW, deny: "0" }] }]),
    ] } }));
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const run = async ms => { clock += ms; C.tick(); await settle(); };
const typing = (channel, user) => C.flux("TYPING_START", JSON.stringify({ op: 0, t: "TYPING_START", d: { channel_id: channel, guild_id: "10", user_id: user, timestamp: 1 } }));
const said = async fn => { told = []; redraws = 0; await fn(); return told; };

check("nobody types", [C.channelListName("20", "hall"), C.channelListName("21", "attic")], ["", ""]);
check("a row's channel: the rows are built again at once", await said(async () => { typing("21", "2"); await run(0); }), [64]);
check("... with the other name", C.channelListName("21", "attic"), "attic [dots]");
check("no plain redraw for it", redraws, 0);
check("somebody more, the name is the same: nothing is built", await said(async () => { typing("21", "3"); await run(1000); }), []);
check("a channel without a row: nothing is built", await said(async () => { typing("23", "2"); await run(1000); }), []);
await run(1000);
check("twice in a second: once more, later", [await said(async () => { typing("20", "2"); await run(0); }), await said(async () => { C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "900", channel_id: "20", guild_id: "10", author: users[1], content: "x", type: 0 } })); await run(300); }), await said(() => run(700))], [[64], [], [64]]);
check("typing runs out", [(await said(async () => { for (let i = 0; i < 12; i++) await run(1000); })).length > 0, C.channelListName("21", "attic")], [true, ""]);

// Each time Discord's whole window is drawn. Where that takes long, it happens more rarely, and still while somebody types.
const sent = id => C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id, channel_id: "20", guild_id: "10", author: users[1], content: "x", type: 0 } }));
let messages = 1000;
const busy = async times => { for (let i = 0; i < times; i++) { if (i % 2) sent(String(messages++)); else typing("20", "2"); for (let k = 0; k < 7; k++) await run(100); } };
const often = async ms => { cost = ms; await busy(10); return (await said(() => busy(60))).length; };   // in 42 seconds
const [fast, slow, slowest] = [await often(30), await often(200), await often(2000)];
check(`30 ms each: about once a second (${fast} in 42 s)`, fast >= 15 && fast <= 42, true);
check(`200 ms each: a twentieth of the time at most (${slow})`, slow >= 2 && slow <= 11, true);
check(`2 s each: still looked at while somebody types (${slowest})`, slowest >= 2 && slowest <= 9, true);
cost = 30; for (let i = 0; i < 12; i++) await run(1000);

// The rows of another server take their place.
C.channelListName("30", "all-shut");
check("the server that was open before is forgotten", await said(async () => { typing("21", "2"); await run(1000); }), []);
for (let i = 0; i < 12; i++) await run(1000);

on.add("Asked"); C.sync();
C.channelListName("20", "hall"); globalThis.asked = [];
const { requestRedraw } = await bundle("@utils/misc");
requestRedraw(); await run(1000);
check("requestRedraw asks for the names too", globalThis.asked, ["20"]);
check("a plugin goes: the rows are built again", await said(() => { on.delete("TypingIndicator"); on.delete("Asked"); C.sync(); }), [64, 0]);
globalThis.asked = [];
requestRedraw(); await run(1000);
check("nobody is asked any more", [globalThis.asked, C.channelListName("20", "hall")], [[], ""]);

on.add("ShowHiddenChannels"); C.sync(); await run(1000);
const name = (id, n) => C.channelListName(id, n);
check("@everyone can't see it: Discord's own lock is enough", name("22", "nobody"), "");
check("only a role of yours can't: ours", name("23", "not-the-role"), "[icons/Lock.svg] not-the-role");
check("only you can't: ours", name("24", "Not you"), "[icons/Lock.svg] Not you");
check("@everyone may: ours", name("25", "Role again"), "[icons/Lock.svg] Role again");
check("age-restricted: Discord's icon has that mark and no lock, so ours", name("26", "aged"), "[icons/Lock.svg] aged");
check("... but a stage's has the lock", name("27", "Aged stage"), "");
check("no channel of the server is open to @everyone: Discord's own", name("30", "all-shut"), "");
check("not hidden", name("31", "open"), "");
for (const [i, [what, , discords]] of voices.entries())
    check(`voice, stage, age-restricted voice, age-restricted stage: ${what}`, [0, 1, 2, 3].map(k => name(`4${i}${k}`, "v") === ""), [discords, discords, false, discords]);
settings.store.showMode = 1;
for (let i = 0; i < 5; i++) await run(1000);
check("the other mode's icon is at every one", [name("22", "nobody"), name("23", "not-the-role")], ["nobody [icons/EyeSlash.svg]", "not-the-role [icons/EyeSlash.svg]"]);
done();
