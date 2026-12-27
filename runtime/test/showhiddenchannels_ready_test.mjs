// Node test: what ShowHiddenChannels makes of READY. On many made-up accounts (test/ready_accounts.js: owners, administrators,
// odd overwrites, threads, categories) the answer is byte for byte what Discord's rules give, written out below the slow way,
// with whole permission numbers.
// Run: node runtime/test/showhiddenchannels_ready_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import vm from "node:vm";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

vm.runInThisContext(fs.readFileSync(new URL("./ready_accounts.js", import.meta.url), "utf8"));
const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v), dataLoad: () => "{}", dataSave: () => { },
    channelListRows: () => 3,
});
const { oddAccount } = globalThis;
const { settings, hidden } = await bundle("plugins/showHiddenChannels");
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
done();
