// Node test: what ShowHiddenChannels makes of READY. On many made-up accounts (test/ready_accounts.js: owners, administrators,
// odd overwrites, threads, categories) the answer is byte for byte what Discord's rules give, written out below the slow way,
// with whole permission numbers. And when Discord gets its READY without the plugin's changes (Cinder ran out of time, another
// plugin failed, the plugin started too late), the hidden channels follow from the stores.
// The same for the server that is open, which comes before READY.
// Run: node runtime/test/showhiddenchannels_ready_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import vm from "node:vm";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

vm.runInThisContext(fs.readFileSync(new URL("./ready_accounts.js", import.meta.url), "utf8"));
const stored = new Map(), injected = [];
let now = 1000, failAt = 0;
const off = new Set(["Slow", "Other"]);
const C = bootCinder({
    now: () => now, pluginEnabled: name => !off.has(name),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v), dataLoad: () => "{}", dataSave: () => { },
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
    channelListRows: () => { if (failAt && !--failAt) throw new Error("cut off here"); return 3; },
}, { allowErrors: /gateway (READY|INITIAL_GUILD): Error|bad frame/ });
const runs = globalThis.runs = [];
const { oddAccount } = globalThis;
const [{ settings, hidden }, { ChannelStore }] = await bundle(["plugins/showHiddenChannels", "@webpack/common", { ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Other", description: "d", authors: [], gateway: { READY(d) { runs.push("Other"); d.other = true; return d; } } });
    definePlugin({ name: "Slow", description: "d", authors: [], gateway: { READY(d) { runs.push("Slow"); globalThis.__cinder.afterInterrupt(); throw new Error("cut off here"); } } });
` }]);
C.sync();
const ME = "100000000000000001";

// ---- the rules, with whole numbers
const big = v => { try { return BigInt(v ?? 0); } catch { return 0n; } };
const canView = (c, g, roles, mine) => {
    if ((g.owner_id ?? g.properties?.owner_id) === ME) return true;
    let p = [g.id, ...mine].reduce((sum, id) => sum | big(roles.findLast(r => r.id === id)?.permissions), 0n);
    if (p & 8n) return true;
    const ows = c.permission_overwrites ?? [], apply = (allow, deny) => { p = p & ~deny | allow; };
    const all = ows.find(o => o.id === g.id), own = ows.find(o => o.type === 1 && o.id === ME), theirs = ows.filter(o => o.type === 0 && o.id !== g.id && mine.includes(o.id));
    if (all) apply(big(all.allow), big(all.deny));
    apply(theirs.reduce((s, o) => s | big(o.allow), 0n), theirs.reduce((s, o) => s | big(o.deny), 0n));
    if (own) apply(big(own.allow), big(own.deny));
    return (p & 1024n) !== 0n;
};
const rules = d => {
    let n = 0;
    d.guilds.forEach((g, i) => {
        const roles = g.roles ?? g.properties?.roles ?? [], mine = d.merged_members[i].find(m => (m.user_id ?? m.user?.id) === ME)?.roles ?? [];
        const inVoice = new Set((g.voice_states ?? []).map(v => v.channel_id)), filter = settings.store.channelFilter, voice = c => c.type === 2 || c.type === 13;
        for (const c of g.channels ?? []) {
            if (!c.id || [10, 11, 12].includes(c.type) || filter && !voice(c) || filter === 2 && !inVoice.has(c.id) || canView(c, g, roles, mine)) continue;
            n++;
            const own = (c.permission_overwrites ??= []).find(o => o.type === 1 && o.id === ME);
            if (own) { own.deny = String(big(own.deny) & ~1024n); own.allow = String(big(own.allow) | 1024n); }
            else c.permission_overwrites.push({ id: ME, type: 1, allow: "1024", deny: "0" });
            if (typeof c.flags === "number" && c.flags & 1 << 17) c.flags &= ~(1 << 17);
            if (typeof c.name !== "string" || !c.name) c.name = "hidden";
            if (c.type === 4 && !c.name.startsWith("🔒 ")) c.name = "🔒 " + c.name;
        }
    });
    return n;
};
let same = 0, all = 0, shown = 0, kept = 0;
const wrong = [];
for (let i = 0; i < 1500; i++) {
    settings.store.channelFilter = i % 5 === 3 ? 1 : i % 5 === 4 ? 2 : 0;
    for (const [type, d] of oddAccount(i)) {
        if (type !== "READY") continue;
        const frame = JSON.stringify({ t: type, s: 1, op: 0, d }), want = JSON.parse(frame), n = rules(want.d), got = C.intercept(type, frame);
        all++; shown += n;
        if (got === (n ? JSON.stringify(want) : "")) same++; else if (wrong.length < 3) wrong.push(`account ${i}`);
        const came = new Map(JSON.parse(frame).d.guilds.flatMap(g => (g.channels ?? []).filter(c => c.id).map(c => [c.id, { ...c, guild_id: c.guild_id ?? g.id, permission_overwrites: c.permission_overwrites ?? [] }])));
        kept += hidden.size === n && [...hidden].every(([id, c]) => JSON.stringify(Object.entries(c).sort()) === JSON.stringify(Object.entries(came.get(id)).sort()));
    }
}
check(`${all} READYs with ${shown} hidden channels: what Discord's rules give, byte for byte`, [same, wrong], [all, []]);
check("...and each hidden channel is kept as Discord sent it", kept, all);
ok("...enough of them have some", shown > all * 2);
settings.store.channelFilter = 0;

// ---- Discord gets READY without the changes
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); C.tick?.(); };
const later = async () => { for (let i = 0; i < 8; i++) { now += 60; await settle(); } };
const G = "200000000000000001", hide = { id: G, type: 0, allow: "0", deny: "1024" };
let session = 0;
const account = () => JSON.stringify({ t: "READY", s: 1, op: 0, d: { session_id: `made-up-${++session}`, user: { id: ME, username: "alice" }, guilds: [{ id: G, name: "g", owner_id: "9", roles: [{ id: G, permissions: "1024" }],
    channels: ["open", "one", "two", "three"].map((name, k) => ({ id: `30000000000000000${k}`, type: 0, name, permission_overwrites: k ? [hide] : [] })) }], merged_members: [[{ user_id: ME, roles: [] }]] } });
const HIDDEN = [1, 2, 3].map(k => `30000000000000000${k}`);
const updates = () => injected.splice(0).filter(f => f.t === "CHANNEL_UPDATE").map(f => [f.d.id, f.d.permission_overwrites.some(o => o.type === 1 && o.id === ME && o.allow === "1024")]);
const follow = [HIDDEN.map(id => [id, true]), HIDDEN];
const start = async frame => { C.flux("READY", frame); await later(); return [updates(), [...hidden.keys()].sort()]; };
await later(); await later();   // (the setting changed above)
injected.length = 0;
let frame = account();
check("READY with them: nothing has to follow", await start(C.intercept("READY", frame)), [[], HIDDEN]);
C.intercept("READY", frame = account());
check("changed, but Discord got the READY as it came: they follow", await start(frame), follow);
failAt = 2;
check("(the work on READY ends after the first channel)", C.intercept("READY", frame = account()), "");
check("cut off: they follow, all of them", await start(frame), follow);
check("the plugin never saw it: they follow", await start(account()), follow);
C.intercept("READY", frame = account());
const second = C.intercept("READY", account());
check("two in a row, the first one as it came: it doesn't count any more", await start(frame), [[], HIDDEN]);
check("...the second one does", await start(second), [[], HIDDEN]);
check("...and the stores have them open", HIDDEN.every(id => ChannelStore.getChannel(id).permission_overwrites.length === 2), true);

// ---- the server that is open: it comes before READY, as INITIAL_GUILD, and READY leaves its channels out
const H = "200000000000000002", VOICE = [1, 2, 3].map(k => `40000000000000000${k}`), BOTH = [...HIDDEN, ...VOICE];
const members = [{ user: { id: ME, username: "alice" }, roles: [] }];
const open = (by = members) => JSON.stringify({ t: "INITIAL_GUILD", s: 1, op: 0, d: { id: H, name: "h", owner_id: "9", roles: [{ id: H, permissions: "1024" }], members: by, voice_states: [],
    channels: VOICE.map(id => ({ id, type: 2, name: "voice", permission_overwrites: [{ ...hide, id: H }] })) } });
const withOpen = () => { const f = JSON.parse(account()); f.d.guilds.push({ id: H, name: "h", owner_id: "9", roles: [{ id: H, permissions: "1024" }], channels: [] }); f.d.merged_members.push([{ user_id: ME, roles: [] }]); return JSON.stringify(f); };
const signIn = async (first, all = f => C.intercept("READY", f)) => { C.flux("INITIAL_GUILD", first); return start(all(withOpen())); };
const joined = id => JSON.parse(C.intercept("send:4", JSON.stringify({ op: 4, d: { guild_id: H, channel_id: id } })) || '{"d":{"channel_id":"as asked"}}').d.channel_id;
const following = [VOICE.map(id => [id, true]), BOTH];
for (const time of ["first", "second"]) check(`the ${time} sign-in: nothing has to follow, and its channels stay known`, await signIn(C.intercept("INITIAL_GUILD", open())), [[], BOTH]);
C.intercept("INITIAL_GUILD", open());
check("Discord got it as it came: they follow", await signIn(open()), following);
check("the plugin never saw it: they follow", await signIn(open()), following);
failAt = 2;
check("(the work on it ends after the first channel)", C.intercept("INITIAL_GUILD", open()), "");
check("cut off: they follow", await signIn(open()), following);
C.intercept("INITIAL_GUILD", open());
check("Discord got both as they came: all follow", await signIn(open(), f => (C.intercept("READY", f), f)), [BOTH.map(id => [id, true]), BOTH]);
check("(a join of one of its voice channels is held back)", VOICE.map(joined), [null, null, null]);

// ---- turned on after READY went to Discord and before Cinder's stores have it, with more channels than one batch takes
const many = () => { const f = JSON.parse(account()); f.d.guilds[0].channels = Array.from({ length: 170 }, (_, k) => ({ id: String(500000000000000000n + BigInt(k)), type: 0, name: "room", permission_overwrites: [hide] })); return JSON.stringify(f); };
off.add("ShowHiddenChannels");
C.sync();
await later();
await start(many());
off.delete("ShowHiddenChannels");
C.sync();
const [came, marked] = await start(many());
check("turned on between the two: all 170 are shown and known as hidden", [new Set(came.filter(c => c[1]).map(c => c[0])).size, marked.length], [170, 170]);
check("...and none from before: this READY doesn't have them", BOTH.filter(id => ChannelStore.getChannel(id) || hidden.has(id)), []);
const [again, stay] = await start(C.intercept("READY", account()));
check("the next READY has them", [again, stay], [[], HIDDEN]);

// ---- the plugin that took too long loses its changes, the others keep theirs (core/js.cpp asks again)
off.clear();
C.sync();
C.intercept("READY", frame);
const without = JSON.parse(C.interceptAgain("READY", frame)).d;
check("asked again without the plugin that was cut off", [without.other, without.guilds[0].channels[1].permission_overwrites.length, runs.filter(r => r === "Slow").length], [true, 2, 1]);
C.intercept("READY", '{"t":"READY","d":');
check("cut off in no plugin: not again", C.interceptAgain("READY", frame), "");
check("asked twice for one READY: the channels of the open server stay known", await signIn(C.intercept("INITIAL_GUILD", open()), f => (C.intercept("READY", f), C.interceptAgain("READY", f))), [[], BOTH]);
check("...and no join goes out", VOICE.map(joined), [null, null, null]);
done();
