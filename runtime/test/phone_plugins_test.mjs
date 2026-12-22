// Every plugin that phones can have, in the whole fake phone (phone_everything.mjs), with what the iOS app has today and
// nothing more: each alone, all together, off again, without internet, and with servers that come without names.
// What the list says of a plugin (table.mjs --plugins) must be what happens.
import { ALL, CHANNEL, GUILD, channels, everything, info as allInfo, people, raw, ready, record, reseed } from "./phone_everything.mjs";
import { there } from "../host/there.mjs";
import { check, done, ok } from "./harness.mjs";

const SHEETS = {
    message: "modules/messages/native/long_press/LongPressMessageActionSheet.tsx",
    user: "modules/user_profile/native/UserProfileOverflowMenu.tsx",
    guild: "modules/guild_action_sheet/native/components/GuildActionSheet.tsx",
    channel: "modules/channel/native/ChannelLongPressActionSheet.tsx",
};
const LISTS = ["members", "dms", "channels", "servers", "profile", "typing"];
const TEXTS = ["hello world", "https://twitter.com/a/status/1?s=20&utm_source=x", "/shrug x", "    a\n    b", "`x` at 12:30"];
const listState = {
    users: Object.fromEntries(people.map(u => [u.id, { id: u.id, username: u.username }])), visible: 40,
    groups: [{ title: "Online", members: people.slice(0, 40).map((u, i) => ({ id: u.id, owner: i === 0 })) }],
    dms: people.slice(1, 20).map((u, i) => ({ id: String(500000000000000001n + BigInt(i)), users: [u.id], name: u.username })),
    channels: channels(CHANNEL, 40).filter(c => c.type !== 4).map(c => ({ id: c.id, type: c.type === 2 ? "voice" : "text", name: c.name, users: c.type === 2 ? people.slice(2, 5).map(u => u.id) : [] })),
    typing: [people[3].id, people[4].id],
};

// A chat, lists and people who do things.
async function start(plugins, { bare, ...options } = {}) {
    reseed();
    const it = await everything({ plugins, shipped: true, listState, ...options }), { p, d } = it;
    it.receive("READY", ready({ guilds: 5, bare }));
    p.C.paneChannel(CHANNEL); d.selected = CHANNEL; d.full = true;
    const raws = it.raws = Array.from({ length: 60 }, () => raw());
    raws[3].author = raws[5].author = people[0]; raws[3].content = "mine";
    raws[7].content = `hey <@${people[0].id}>`; raws[7].mentions = [people[0]];
    raws[13].author = people[12]; raws[13].content = "from a blocked person";
    Object.assign(raws[15], { type: 19, message_reference: { channel_id: CHANNEL, message_id: raws[2].id, guild_id: GUILD }, referenced_message: raws[2] });
    it.receive("GUILD_MEMBERS_CHUNK", { guild_id: GUILD, members: people.slice(0, 60).map((user, i) => ({ user, roles: i % 4 ? [String(BigInt(GUILD) + 9n + BigInt(i % 12))] : [], nick: i % 5 ? null : `nick ${i}`, joined_at: "2025-01-01T00:00:00Z" })), chunk_index: 0, chunk_count: 1 });
    for (const m of raws) it.receive("MESSAGE_CREATE", m);
    for (const [i, u] of people.slice(0, 40).entries()) it.receive("PRESENCE_UPDATE", { user: { id: u.id }, guild_id: GUILD, status: "online", client_status: i % 2 ? { mobile: "online" } : { desktop: "idle", web: "dnd" }, activities: [] });
    it.receive("VOICE_STATE_UPDATE", { guild_id: GUILD, channel_id: "300000000000000009", user_id: people[2].id, session_id: "x" });
    it.receive("TYPING_START", { channel_id: "300000000000000002", guild_id: GUILD, user_id: people[4].id, timestamp: 1 });
    it.receive("MESSAGE_DELETE", { id: raws[9].id, channel_id: CHANNEL, guild_id: GUILD });
    it.receive("MESSAGE_UPDATE", { ...raws[11], content: "edited now", edited_timestamp: new Date(1766000900000).toISOString() });
    it.chat.open(p, CHANNEL, raws.map(record));
    it.input = it.box.open(p, CHANNEL);
    for (let i = 0; i < 6; i++) await it.round(400);
    return it;
}
// What is on screen, as words. Several plugins can add to one line, so a line counts by its pieces.
const words = (v, out = []) => {
    if (typeof v === "string" || typeof v === "number") out.push(...String(v).split(/ {2}\u00b7 {2}|, /));
    else if (v && typeof v === "object") for (const x of Object.values(v)) words(x, out);
    return out;
};
const drawn = root => {
    const out = [];
    const walk = n => {
        if (typeof n === "string") { out.push(n); return; }
        for (const k of ["label", "xml", "accessibilityLabel"]) if (typeof n.props?.[k] === "string") out.push(`${k}: ${n.props[k].slice(0, 80)}`);
        const colour = [].concat(n.props?.style).flat(9).find(s => s?.color)?.color;
        if (colour) out.push(`colour: ${colour}`);
        (n.children ?? []).forEach(walk);
    };
    root.tree().forEach(walk);
    return out;
};
async function look(it, { menus = true, sends = true } = {}) {
    const { p, chat, lists, box, d, raws, input } = it, out = {};
    const close = () => { while (d.sheets.length) d.sheets.pop().root.unmount(); };
    raws.forEach((m, i) => { out[`row ${i}`] = words(chat.row(m.id)).filter(t => t !== m.id); });
    for (const name of LISTS) {
        const root = lists.show(p, name);
        for (let i = 0; i < 3; i++) { root.render(); await it.round(200); }
        out[name] = drawn(root);
        root.unmount();
    }
    for (let i = 0; i < 3; i++) { input.root.render(); await it.round(100); }
    out.box = drawn(input.root);
    out.commands = box.list(p).map(c => c.name ?? c.untranslatedName);
    if (menus) {
        close();
        for (const i of [0, 1, 2, 3, 9, 13]) { out[`menu of message ${i}`] = d.labels(await d.show(p, SHEETS.message, { message: record(raws[i]), channel: { id: CHANNEL, guild_id: GUILD } })).flat(); close(); }
        d.channels = { [CHANNEL]: { id: CHANNEL, name: "channel-0", type: 0, guild_id: GUILD } };
        for (const [name, props] of [["user", { user: people[5], guildId: GUILD, channelId: CHANNEL }], ["guild", { guild: { id: GUILD, name: "Server 0" } }], ["channel", { channelId: CHANNEL }]]) {
            const root = d.mount(p, SHEETS[name], props);
            await it.round(50);
            out[`menu of a ${name}`] = root.all("Popup")[0]?.props.sections.flat() ?? root.all("Row").map(r => r.props.label);
            root.unmount();
        }
    }
    if (sends) for (const text of TEXTS) {
        input.type(text); await it.round(50);
        input.send(); for (let i = 0; i < 4; i++) await it.round(100);
        out[`send ${text.slice(0, 12)}`] = box.sent.splice(0).map(([, m]) => m.content);
        input.type("");
    }
    return out;
}
// Taps every entry that a plugin adds to the menus. Returns how many.
async function tapAll(it, seen) {
    const { p, d, raws } = it, M = { [CHANNEL]: { id: CHANNEL, name: "channel-0", type: 0, guild_id: GUILD } };
    const close = () => { while (d.sheets.length) d.sheets.pop().root.unmount(); };
    const menus = [0, 3, 13].map(i => [`menu of message ${i}`, () => d.show(p, SHEETS.message, { message: record(raws[i]), channel: M[CHANNEL] })]);
    for (const [name, props] of [["guild", { guild: { id: GUILD, name: "Server 0" } }], ["channel", { channelId: CHANNEL }]]) menus.push([`menu of a ${name}`, async () => d.mount(p, SHEETS[name], props)]);
    let taps = 0;
    for (const [menu, open] of menus) for (const label of minus(seen[menu], plain[menu])) {
        close();
        const root = await open();
        const row = root.all("Row").find(r => r.props.label === label);
        if (!row?.props.onPress) continue;
        row.props.onPress();
        taps++;
        for (let i = 0; i < 4; i++) await it.round(200);
    }
    close();
    return taps;
}
const minus = (a, b) => { const left = [...b]; return a.filter(x => { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); return i < 0; }); };
const different = (a, b) => Object.keys(a).filter(k => minus(a[k], b[k]).length || minus(b[k], a[k]).length);
const errors = ({ p }) => [...new Set([...p.log.filter(l => l.startsWith("error")).map(l => l.split("\n")[0].slice(0, 200)), ...p.failed])];
const nameOf = Object.fromEntries((await allInfo()).plugins.map(p => [p.folder, p]));

const plain = await look(await start([]));
const found = { list: [], stopped: [], absent: [], unlisted: [], errors: [], left: [] }, alone = {};
let taps = 0;
for (const folder of ALL) {
    const it = await start([folder]), { p } = it, about = nameOf[folder], { name } = about, s = p.status(name);
    // What the list says: every feature of needs is there, or one of those in a list of needs.
    const works = about.needs.every(n => [n].flat().some(there));
    if ((s.state === "yes") !== works) found.list.push(`${name}: the list says it ${works ? "works" : "waits"}, the phone says ${s.state} (${s.missing})`);
    if (s.started !== works) found.stopped.push(name);
    alone[folder] = await look(it);
    taps += await tapAll(it, alone[folder]);
    // Its page can only name what is missing if the list has all that it uses.
    // No loss: an icon in a text comes as its label without image.inline, and a toast only takes the place of a notification.
    const listed = new Set([...about.needs.flat(), ...about.also, "image.inline"]);
    if (listed.has("notify")) listed.add("toast");
    for (const f of it.used[name] ?? []) if (!listed.has(f)) found.unlisted.push(`${name}: ${f}`);
    found.absent.push(...it.absent.map(a => `${name} calls ${a}`));
    found.errors.push(...errors(it).map(e => `${name}: ${e}`));
    if (works && !about.required) {
        p.setPlugin(name, false);
        for (let i = 0; i < 4; i++) await it.round(400);
        const now = await look(it, { menus: false, sends: false }), rest = different(now, plain).filter(k => k in now);
        if (rest.length || it.timers()[name]) found.left.push(`${name}: ${rest} ${it.timers()[name] ?? 0} timers`);
    }
}
ok("there are plugins to look at", ALL.length > 80 && Object.keys(alone).length === ALL.length);
check("each works or waits, as the list says", found.list, []);
check("one that works runs, one that waits doesn't", found.stopped, []);
check("none calls a native function that phones don't have", found.absent, []);
check("what it uses is in the list", found.unlisted, []);
check("nothing goes wrong", found.errors, []);
check("switched off, all is as Discord made it, and no timer is left", found.left, []);
ok("their entries in the menus were tapped", taps > 25, taps);
ok("many of them do something here", ALL.filter(f => different(alone[f], plain).length).length > 25, ALL.filter(f => different(alone[f], plain).length).length);

{   // ---- all together ----
    const it = await start(ALL), all = await look(it), lost = [];
    for (const f of ALL) for (const k of Object.keys(plain)) {
        const gone = minus(minus(alone[f][k], plain[k]), all[k]);
        if (gone.length) lost.push(`${nameOf[f].name} in ${k}: ${JSON.stringify(gone).slice(0, 120)}`);
    }
    check("together, each still does what it does alone", lost, []);
    check("together, nothing goes wrong", [errors(it), it.absent], [[], []]);
    const on = [...it.p.C.plugins].filter(p => p.started && !p.required).map(p => p.name);
    for (let n = 0; n < 3; n++) {
        for (const name of on) it.p.setPlugin(name, false);
        for (let i = 0; i < 4; i++) await it.round(400);
        if (n === 2) break;
        for (const name of on) it.p.setPlugin(name, true);
        for (let i = 0; i < 5; i++) await it.round(400);
    }
    const now = await look(it, { menus: false, sends: false });
    check("all off, on and off again: as Discord made it", different(now, plain).filter(k => k in now), []);
    check("and no timer of theirs is left", Object.keys(it.timers()).filter(o => on.includes(o)), []);
}
{   // ---- what phones really get ----
    const bare = await start(ALL, { bare: true });
    await look(bare);
    check("servers without channels, names and roles: nothing goes wrong", [errors(bare), bare.absent], [[], []]);
    const offline = await start(ALL, { web: () => ({ status: 0, body: "" }), answer: () => undefined });
    await look(offline);
    for (let i = 0; i < 60; i++) await offline.round(5000);
    // ClearURLs says that its rules didn't load, until #327 (which tries again) is here too.
    check("without internet: nothing goes wrong", [errors(offline).filter(e => !e.startsWith("error ClearURLs start: TypeError: fetch")), offline.absent], [[], []]);
}
done();
