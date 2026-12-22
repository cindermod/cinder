// Memory over a long day in the fake phone. For comparing, not a test:
//   node --expose-gc --import ./runtime/test/quickjs_env.mjs runtime/test/phone_memory.mjs all|none|a,b,c [rounds]
import { ALL, CHANNEL, GUILD, channels, everything, people, pick, raw, rand, ready, record } from "./phone_everything.mjs";
const say = (...a) => process.stdout.write(`${a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")}\n`);
const which = process.argv[2] ?? "all", rounds = +(process.argv[3] ?? 12), PER = +(process.argv[4] ?? 600);
const users = Object.fromEntries(people.map(u => [u.id, { id: u.id, username: u.username }]));
const it = await everything({ plugins: which === "none" ? [] : which === "all" ? ALL : which.split(","), listState: { users, groups: [{ title: "Online", members: people.slice(0, 200).map(u => ({ id: u.id })) }] } });
const { p, chat, lists, d } = it;
const sheet = "modules/messages/native/long_press/LongPressMessageActionSheet.tsx";
it.receive("READY", ready({ guilds: 20 })); p.C.setSelected(CHANNEL); d.selected = CHANNEL;
await it.round(500); while (d.sheets.length) d.sheets.pop().root.unmount();
const heap = () => { for (let i = 0; i < 5; i++) globalThis.gc(); return process.memoryUsage().heapUsed / 1e6; };
const members = lists.show(p, "members");
let opened = false; const out = [];
for (let r = 0; r <= rounds; r++) {
    const channel = String(BigInt(CHANNEL) + BigInt(r % 8));
    let fresh = Array.from({ length: PER }, () => raw({ channel_id: channel }));
    p.C.setSelected(channel); d.selected = channel;
    for (const [i, m] of fresh.entries()) {
        it.receive("MESSAGE_CREATE", m);
        if (i % 10 === 0) it.receive("MESSAGE_DELETE", { id: m.id, channel_id: channel, guild_id: GUILD });
        if (i % 7 === 0) it.receive("MESSAGE_UPDATE", { ...m, content: `${m.content} edited`, edited_timestamp: new Date().toISOString() });
        if (i % 3 === 0) it.receive("PRESENCE_UPDATE", { user: { id: pick(people).id }, guild_id: GUILD, status: pick(["online", "idle", "offline"]), client_status: { desktop: "online" }, activities: [] });
        if (i % 5 === 0) it.receive("TYPING_START", { channel_id: channel, guild_id: GUILD, user_id: pick(people).id, timestamp: 1 });
    }
    await it.round(100);
    const rows = fresh.slice(-50).map(record);
    if (opened) chat.go(rows); else { chat.open(p, channel, rows); opened = true; }
    for (let i = 0; i < 4; i++) await it.round(400);
    lists.scroll("members", (r * 10) % 180); members.render(); await it.round(100); members.render();
    const root = await d.show(p, sheet, { message: rows[r % 50], channel: { id: channel, guild_id: GUILD } }); root.tree();
    while (d.sheets.length) d.sheets.pop().root.unmount();
    for (let i = 0; i < 20; i++) await it.round(3000);
    fresh = undefined;
    for (const a of [p.log, p.reports, p.failed, it.server.sent, it.fetched, it.got, chat.sent, chat.log, d.log, d.parsed, it.box.sent]) a.length = 0;
    out.push(heap());
}
say(which.slice(0, 40), "MB after each round:", out.map(x => x.toFixed(1)).join(" "), "| last half, KB per round:", Math.round((out.at(-1) - out[Math.ceil(rounds / 2)]) / (rounds - Math.ceil(rounds / 2)) * 1000), "timers", it.timers(), "discord timers", p.discord.timers.size);
process.exit(0);
