// What presences, typing and messages elsewhere cost, with so many messages on screen. For comparing, not a test:
//   node --jitless --import ./runtime/test/quickjs_env.mjs runtime/test/phone_busy.mjs all|each|a,b,c [messages]
import { performance } from "node:perf_hooks";
import { ALL, CHANNEL, GUILD, everything, people, pick, raw, ready, record, reseed } from "./phone_everything.mjs";
const say = s => process.stdout.write(`${s}\n`), n = +(process.argv[3] ?? 50);
const lists = process.argv[2] === "each" ? [[], ...ALL.map(f => [f])] : [process.argv[2] === "all" ? ALL : process.argv[2].split(",")];
const rows = [];
for (const plugins of lists) {
    reseed();
    const it = await everything({ plugins }), { p, chat } = it;
    it.receive("READY", ready({ guilds: 20 })); p.C.setSelected(CHANNEL);
    const raws = Array.from({ length: n }, () => raw());
    for (const m of raws) it.receive("MESSAGE_CREATE", m);
    chat.open(p, CHANNEL, raws.map(record));
    for (let i = 0; i < 6; i++) await it.round(400);
    const run = async (name, make) => {
        let asked = 0, ticks = 0, ms = 0;
        const again = p.C.tick; p.C.tick = () => { const t = performance.now(); try { return again(); } finally { ms += performance.now() - t; ticks++; } };
        it.resetCost(); chat.sent.length = 0;
        for (let i = 0; i < 40; i++) { for (let k = 0; k < 10; k++) it.receive(...make()); p.tick(100); await p.settle(); p.discord.fire(100); await p.settle(); }
        p.C.tick = again;
        const c = Object.entries(it.cost).filter(([k]) => k.startsWith("gateway.events <")).reduce((a, [, x]) => a + x.ms, 0);
        return [name, ms / 40, c / 400, chat.sent.length];
    };
    const presence = await run("presence", () => ["PRESENCE_UPDATE", { user: { id: pick(people).id }, guild_id: GUILD, status: pick(["online", "idle", "dnd", "offline"]), client_status: { desktop: "online" }, activities: [] }]);
    let stranger = 0;
    const strangers = await run("presence of others", () => ["PRESENCE_UPDATE", { user: { id: `9000000000000${1000 + stranger++}` }, guild_id: GUILD, status: "online", client_status: { desktop: "online" }, activities: [] }]);
    const typing = await run("typing", () => ["TYPING_START", { channel_id: pick([CHANNEL, "300000000000000002"]), guild_id: GUILD, user_id: pick(people).id, timestamp: 1 }]);
    const elsewhere = await run("messages elsewhere", () => ["MESSAGE_CREATE", raw({ channel_id: "300000000000000003" })]);
    rows.push([plugins.length > 1 ? "all" : plugins[0] ?? "none", presence, strangers, typing, elsewhere]);
}
for (const [f, ...r] of rows.sort((a, b) => b[1][1] + b[2][1] + b[3][1] - a[1][1] - a[2][1] - a[3][1]).slice(0, 14)) say(`${f.padEnd(24)} ${r.map(([k, ms, ev, sent]) => `${k}: ${ms.toFixed(1)} ms per redraw, ${ev.toFixed(2)} ms per event, ${sent} updates`).join(" | ")}`);
process.exit(0);
