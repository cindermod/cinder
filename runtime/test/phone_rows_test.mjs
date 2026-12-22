// After any change, the rows show what they would show if everything was asked again (docs/host-contract.md, "Drawing
// again"). A change only asks about what it is about; this finds what it forgot. It takes every plugin that draws in rows,
// also a new one, alone, with its options as they come, with all of them the other way, and with every value of a choice. And one
// that is made up here and shows all that the stores know, for what no plugin shows yet.
import { decided, folders, runtime } from "../host/build.mjs";
import { check, done, ok } from "./harness.mjs";
import { client } from "./phone_rows.mjs";

const ROWS = ["text.messageHeader", "text.authorName", "text.replyName", "text.memberRow", "text.dmRow", "text.channelRow", "text.typing", "color.user"];
const BOOLEAN = 3, SELECT = 4;   // OptionType in js/cinder.js
const built = await runtime(folders.filter(f => !decided.leftOut[f] && !decided.offLimits[f]));
const plugins = built.info.plugins.filter(p => [...p.needs.flat(), ...p.also].some(f => ROWS.includes(f)));

// The clock of plugins (Date.now) goes with that of the phone.
const real = Date.now, START = real();
let passed = 0;
Date.now = () => START + passed;

const ME = "7", A = "5", B = "6", GONE = "9", S = "2", T = "3", MODERATOR = String(1n << 40n), day = 86400000;
const C = "10", D = "11";
const user = (id, more) => ({ id, username: `user${id}`, global_name: null, ...more });
const member = (id, more) => ({ guild_id: S, user: user(id), roles: [], nick: null, joined_at: "2025-01-01T00:00:00Z", ...more });
const role = (id, more) => ({ id, name: `role ${id}`, color: 0, position: 1, permissions: "0", hoist: true, ...more });
const server = (id, more) => ({
    id, properties: { id, name: `server ${id}`, owner_id: B }, roles: [role(id, { name: "@everyone", position: 0, permissions: "1024" }), role(`${id}0`, { name: "mods", color: 0xff0000, position: 5 }), role(`${id}1`, { position: 9, permissions: MODERATOR })],
    channels: [{ id: `${id}5`, type: 0, name: "chat", position: 0, permission_overwrites: [] }, { id: `${id}6`, type: 0, name: "other", position: 1, permission_overwrites: [] }],
    members: [member(ME, { guild_id: id }), member(A, { guild_id: id, roles: [`${id}0`] }), ...[B, C, D].map(m => member(m, { guild_id: id }))], ...more,
});
const ready = (me, more) => ({ user: user(me), session_id: "here", guilds: [server(S), server(T)], private_channels: [{ id: "80", type: 1, recipient_ids: [A] }], users: [A, B, C, D].map(id => user(id)), relationships: [{ id: A, type: 1, nickname: "Buddy" }], sessions: [], ...more });
// What only the first account may see. OWN: words of it that a row could show ("dnd": the status of a friend).
const OWN = ["Own server", "own-chat", "Own nick", "Own friend", "dnd", "#123456"];
const own = () => ready(ME, { relationships: [{ id: A, type: 1, nickname: "Own friend" }, { id: B, type: 2 }], guilds: [server(S, {
    properties: { id: S, name: "Own server", owner_id: ME }, roles: [role(S, { name: "@everyone", position: 0, permissions: "1024" }), role("20", { name: "mods", color: 0x123456, position: 5 })],
    channels: [{ id: "25", type: 0, name: "own-chat", position: 0, permission_overwrites: [] }], members: [member(ME), member(A, { roles: ["20"] }), member(B, { nick: "Own nick", roles: ["20"] })],
})] });
// The other account, in the same server.
const other = p => { sends(p, "READY", ready("8", { relationships: [] })); p.C.paneChannel("25"); };
const online = (id, client) => ({ user: { id }, guild_id: S, status: "online", client_status: { [client]: "online" }, activities: [] });
const message = (id, author, more) => ({ id, channel_id: "25", guild_id: S, content: "hi", type: 0, flags: 0, timestamp: "2026-01-01T00:00:10Z", nonce: "1400000000000000000", author: user(author), ...more });

// Everything a client may ask while it draws. What Discord itself gives (names, messages) stays the same here.
function draw(p) {
    const out = {}, get = (feature, key, ...question) => { out[`${feature} ${key}`] = p.row(feature).get(key, ...question); };
    for (const [id, by] of [["100", ME], ["101", A], ["102", B], ["103", A], ["104", GONE]]) {
        get("text.messageHeader", id, message(id, by));
        get("text.authorName", id, message(id, by), `name ${by}`);
        get("text.replyName", id, message(id, by), `name ${by}`, message("150", B));
    }
    for (const id of [ME, A, B]) { get("text.memberRow", id, "text", S, id, id === B); get("text.dmRow", id, "80", id); }
    get("text.memberRow", "crown", "crown", S);
    for (const id of ["25", "26", "35"]) get("text.channelRow", id, id, "a channel");
    get("text.typing", "several", "several", "a, b"); get("text.typing", "some", "some", "user5 is typing");
    for (const kind of ["voice", "mention", "typing"]) for (const id of [ME, A, B]) get("color.user", `${kind} ${id}`, kind, S, id, `user${id}`);
    get("color.user", "a name", "mention", S, "", `user${A}`);
    get("color.user", "a title", "roleHeader", S, "", "mods");
    return out;
}

// [what changes, how]. They come one after the other, on the same phone.
// As the gateway sends it: to the stores, then to the plugins that listen.
const sends = (p, type, d) => p.C.flux(type, JSON.stringify({ d }));
const feed = (type, d) => p => sends(p, type, d);
// RoleColorEverywhere keeps the colours of names for 5 seconds. After so long the full redraw looks them up again, so a change
// that this plugin missed is seen, and the next change finds a new list.
const LONG = 6000;
const CHANGES = [
    ["somebody comes online", feed("PRESENCE_UPDATE", online(A, "mobile"))],
    ["on another device", feed("PRESENCE_UPDATE", online(A, "desktop"))],
    ["in the member list", feed("GUILD_MEMBER_LIST_UPDATE", { guild_id: S, ops: [{ op: "SYNC", items: [{ member: { ...member(B), presence: online(B, "web") } }] }] })],
    ["after READY", feed("READY_SUPPLEMENTAL", { merged_presences: { friends: [online(A, "web")], guilds: [] } })],
    ["your own devices", feed("SESSIONS_REPLACE", [{ session_id: "x", status: "online", client_info: { client: "mobile", os: "ios", version: 0 }, activities: [] }])],
    // Four who type stand by their names in one line.
    ["four people type", p => { for (const id of [A, B, C, D]) sends(p, "TYPING_START", { channel_id: "25", guild_id: S, user_id: id, timestamp: 1 }); }],
    ["a nickname", feed("GUILD_MEMBER_UPDATE", member(A, { roles: ["20"], nick: "Ann" }))],
    ["another name", feed("USER_UPDATE", user(B, { global_name: "Bea" }))],
    ["they stop typing", () => { }, 12000],
    ["a role is taken away", feed("GUILD_MEMBER_UPDATE", member(A)), LONG],
    ["a role is given", feed("GUILD_MEMBER_UPDATE", member(A, { roles: ["20"] })), LONG],
    ["the colour of a role", feed("GUILD_ROLE_UPDATE", { guild_id: S, role: role("20", { name: "mods", color: 0x00ff00, position: 5 }) }), LONG],
    ["the name of a role", feed("GUILD_ROLE_UPDATE", { guild_id: S, role: role("20", { name: "others", color: 0x00ff00, position: 5 }) })],
    ["and back", feed("GUILD_ROLE_UPDATE", { guild_id: S, role: role("20", { name: "mods", color: 0x0000ff, position: 5 }) })],
    ["a timeout", feed("GUILD_MEMBER_UPDATE", member(A, { roles: ["20"], communication_disabled_until: new Date(START + 30 * day).toISOString() }))],
    ["the timeout is taken back", feed("GUILD_MEMBER_UPDATE", member(A, { roles: ["20"], communication_disabled_until: null }))],
    ["a timeout, in a chunk", feed("GUILD_MEMBERS_CHUNK", { guild_id: S, members: [member(A, { roles: ["20"], communication_disabled_until: new Date(START + 30 * day).toISOString() })], chunk_index: 0, chunk_count: 1 })],
    ["you may moderate", feed("GUILD_MEMBER_UPDATE", member(ME, { roles: ["21"] }))],
    ["you may no longer", feed("GUILD_MEMBER_UPDATE", member(ME))],
    ["the role of yours may moderate, by a role", p => { sends(p, "GUILD_MEMBER_UPDATE", member(ME, { roles: ["20"] })); sends(p, "GUILD_ROLE_UPDATE", { guild_id: S, role: role("20", { name: "mods", color: 0x0000ff, position: 5, permissions: MODERATOR }) }); }],
    ["the server is yours", feed("GUILD_UPDATE", { id: S, owner_id: ME })],
    ["and somebody else's", feed("GUILD_UPDATE", { id: S, owner_id: B })],
    ["without roles again", feed("GUILD_MEMBER_UPDATE", member(ME))],
    ["a timeout that runs out", p => { sends(p, "GUILD_MEMBER_UPDATE", member(A, { roles: ["20"], communication_disabled_until: new Date(Date.now() + 5000).toISOString() })); }, LONG],
    ["somebody leaves", feed("GUILD_MEMBER_REMOVE", { guild_id: S, user: user(A) }), LONG],
    ["and comes back", feed("GUILD_MEMBER_ADD", member(A, { roles: ["20"] })), LONG],
    ["a role is deleted", feed("GUILD_ROLE_DELETE", { guild_id: S, role_id: "20" }), LONG],
    ["a role is made", p => { sends(p, "GUILD_ROLE_CREATE", { guild_id: S, role: role("20", { name: "mods", color: 0xff00ff, position: 5 }) }); }],
    ["a friend's nickname", feed("RELATIONSHIP_UPDATE", { id: A, type: 1, nickname: "Pal" })],
    ["no friend any more", feed("RELATIONSHIP_REMOVE", { id: A, type: 1 })],
    ["a new friend, with a nickname", feed("RELATIONSHIP_ADD", { id: A, type: 1, nickname: "Mate", user: user(A) })],
    ["which is taken away", feed("RELATIONSHIP_UPDATE", { id: A, type: 1, nickname: null })],
    ["somebody types", feed("TYPING_START", { channel_id: "26", guild_id: S, user_id: B, timestamp: 1 })],
    ["who is blocked meanwhile", feed("RELATIONSHIP_ADD", { id: B, type: 2, user: user(B) })],
    ["not blocked any more", feed("RELATIONSHIP_REMOVE", { id: B, type: 2 })],
    ["types where it is muted", p => { sends(p, "USER_GUILD_SETTINGS_UPDATE", { guild_id: S, channel_overrides: [{ channel_id: "26", muted: true }] }); sends(p, "TYPING_START", { channel_id: "26", guild_id: S, user_id: A, timestamp: 1 }); }],
    ["no longer muted", feed("USER_GUILD_SETTINGS_UPDATE", { guild_id: S, channel_overrides: [] })],
    ["somebody types in the open chat", feed("TYPING_START", { channel_id: "25", guild_id: S, user_id: A, timestamp: 1 })],
    ["another chat is open, where somebody types", p => p.C.paneChannel("26")],
    ["the first chat again", p => p.C.paneChannel("25")],
    ["nobody types any more", () => { }, 12000],
    ["a channel for some only", feed("CHANNEL_UPDATE", { id: "25", guild_id: S, type: 0, name: "chat", permission_overwrites: [{ id: S, type: 0, allow: "0", deny: "1024" }] })],
    ["another name of a channel", feed("CHANNEL_UPDATE", { id: "25", guild_id: S, type: 0, name: "talk", permission_overwrites: [] })],
    ["a profile is opened", p => { p.C.http("res:GET /users/:id/profile", `/users/${A}/profile`, 200, JSON.stringify({ user: user(A), user_profile: { pronouns: "They/Them" }, guild_member_profile: { guild_id: S, pronouns: "" } })); }],
    ["another server is open", p => p.C.paneChannel("35")],
    ["the first server again", p => p.C.paneChannel("25")],
    ["a server is gone", feed("GUILD_DELETE", { id: T })],
    ["the open one too", feed("GUILD_DELETE", { id: S })],
    ["it comes back", p => { sends(p, "GUILD_CREATE", server(S)); p.C.paneChannel("25"); }],
    ["every option, once", (p, info) => { const store = p.C.plugins.find(x => x.name === info.name).settings?.store; for (const [key, value] of Object.entries(turned(info, store))) store[key] = value; }],
    ["on the plugin's page, back", (p, info, given) => { for (const key of Object.keys(turned(info, {}))) { if (key in given) p.saved.set(`${info.name}.${key}`, JSON.stringify(given[key])); else p.saved.delete(`${info.name}.${key}`); globalThis.__native.settingSet("Test", "newer", "1"); p.C.settingChanged(info.name, key); } }],
    ["connected again, a friend has another nickname", feed("READY", ready(ME, { relationships: [{ id: A, type: 1, nickname: "Chum" }] }))],
    ["connected again, without servers", feed("READY", ready(ME, { guilds: [], relationships: [{ id: A, type: 1, nickname: "Friend" }] }))],
    ["with servers and people who are online", p => { sends(p, "READY", ready(ME)); p.C.paneChannel("25"); sends(p, "PRESENCE_UPDATE", online(A, "mobile")); }],
    ["another account, without servers", feed("READY", ready("8", { guilds: [], relationships: [], users: [] }))],
    ["the first one again", p => { sends(p, "READY", ready(ME)); p.C.paneChannel("25"); sends(p, "PRESENCE_UPDATE", online(A, "mobile")); }],
    ["another account, with servers", other],
    ["the first one, with what only it may see", p => { sends(p, "READY", own()); p.C.paneChannel("25"); sends(p, "PRESENCE_UPDATE", { ...online(A, "mobile"), status: "dnd" }); }, LONG],
    // READY comes in steps. Here the other account's stops before its servers, among users who are known already.
    ["another account that is still connecting", p => { p.connecting = p.C.storeSteps("READY", ready("8", { guilds: [], relationships: [], users: Array(600).fill(user(A)) })); p.connecting.next(); }],
    ["and is connected, in the same server", p => { for (const _ of p.connecting); other(p); }],
];
const SECOND = ["another account that is still connecting", "and is connected, in the same server"];
// Every option of a plugin the other way: what is on goes off, and of several the last.
function turned(info, now) {
    const out = {};
    for (const o of info.options) {
        const value = now?.[o.key] ?? o.default;
        if (o.type === BOOLEAN) out[o.key] = !value;
        else if (o.type === SELECT && o.options?.length) { const { value: last } = o.options.at(-1); out[o.key] = JSON.stringify(last) === JSON.stringify(value) ? o.options[0].value : last; }
    }
    return out;
}

// Shows about a row all that belongs to it: its user, its channel and server, and what you may do.
const EVERYTHING = { name: "Everything", folder: "", options: [] };
function everything(p) {
    const { ChannelStore, GuildMemberStore, GuildStore, PermissionStore, PresenceStore, RelationshipStore, SelectedGuildStore, UserStore } = p.shim("@webpack/common");
    const about = (id, channel) => {
        const m = GuildMemberStore.getMember(S, id), g = GuildStore.getGuild(channel?.guild_id ?? S);
        return [UserStore.getUser(id)?.global_name, m?.nick, m?.colorString, m?.communicationDisabledUntil, RelationshipStore.getNickname(id), RelationshipStore.isBlocked(id), PresenceStore.getStatus(id), g?.name, g?.ownerId,
            channel?.name, !!g && PermissionStore.can(1n << 40n, g), !!channel && PermissionStore.can(1024n, channel)].map(x => String(x ?? "-")).join(" ");
    };
    p.C.definePlugin({ name: "Everything", description: "", authors: [], required: true,
        renderMessageDecoration: ({ message }) => about(message.author.id, ChannelStore.getChannel(message.channel_id)),
        renderMemberListDecorator: ({ user }) => about(user.id),
        // By the server that is open, also for somebody whose id is known. Without an id, who types asks again already.
        userColor: (kind, { userId }) => userId && GuildMemberStore.getMember(SelectedGuildStore.getGuildId(), userId)?.colorString || undefined,
        channelListName: channel => { const c = ChannelStore.getChannel(channel.id); return [c?.name, GuildStore.getGuild(c?.guild_id)?.name, !!c && PermissionStore.can(1024n, c)].join(" "); } });
    p.C.syncOne("Everything");
}

const old = [], broken = [], kept = [], ownShown = new Set(), moved = new Map(CHANGES.map(([what]) => [what, new Set()])), drew = new Set();
const start = (info, settings) => client({ also: ["http.response"], built, plugins: info.folder ? [info.folder] : [], settings: { [info.name]: settings } });
async function run(info, settings, how) {
    const p = await start(info, settings);
    const wait = async ms => { for (let t = 0; t < ms; t += 100) { p.tick(100); passed += 100; await p.draw(); } };
    const shown = async () => { draw(p); await wait(200); return draw(p); };
    const words = answers => Object.fromEntries(Object.entries(answers).map(([key, a]) => [key, JSON.stringify(a) ?? "as Discord has it"]));
    async function compare(what) {
        // No time passes between the two, so nothing can end in between (somebody's typing, a timeout).
        const look = async () => { draw(p); await p.draw(); return words(draw(p)); }, now = await look(), { timers } = p.C;
        p.C.timers = { ...timers, setTimeout: f => { f(); return 0; } };
        try { globalThis.__native.requestRedraw(); } finally { p.C.timers = timers; }
        const right = await look();
        for (const key of Object.keys(right)) {
            if (now[key] !== right[key]) old.push(`${info.name}${how}, ${what}: ${key} shows ${now[key].slice(0, 60)}, right is ${right[key].slice(0, 60)}`);
            if (right[key] !== "as Discord has it") drew.add(info.name);
        }
        return right;
    }
    if (!info.folder) everything(p);
    else if (!p.status(info.name).started) { broken.push(`${info.name} doesn't run here: ${p.status(info.name).missing}`); return; }
    // Discord draws before Cinder knows anything.
    await shown();
    sends(p, "READY", ready(ME)); await wait(700);
    await compare("connected, no chat is open yet");
    p.C.paneChannel("25"); await wait(700);
    let before = await compare("the first chat");
    for (const [what, change, ms = 700] of CHANGES) {
        change(p, info, settings);
        await wait(ms);
        const now = await compare(what);
        if (Object.keys(now).some(k => now[k] !== before[k])) moved.get(what).add(info.name);
        before = now;
        for (const [key, text] of Object.entries(now)) for (const word of OWN) if (text.includes(word)) {
            if (SECOND.includes(what)) kept.push(`${info.name}${how}, ${what}: ${key} shows ${word}`);
            else if (what === "the first one, with what only it may see") ownShown.add(word);
        }
    }
    // The other account sees what it would see if the first had never been here.
    if (!info.folder) {
        const q = await start(info, settings);
        everything(q); other(q);
        for (let t = 0; t < 700; t += 100) { q.tick(100); await q.draw(); }
        draw(q); await q.draw();
        const fresh = words(draw(q));
        for (const key of Object.keys(fresh)) if (before[key] !== fresh[key]) kept.push(`${key} shows ${before[key]}, without the first account ${fresh[key]}`);
    }
    if (info.folder) {
        p.setPlugin(info.name, false); await wait(700);
        await compare("switched off");
        p.setPlugin(info.name, true); await wait(700);
        await compare("and on");
    }
    broken.push(...p.log.filter(l => l.startsWith("error")).map(l => `${info.name}: ${l.split("\n")[0].slice(0, 200)}`));
}
for (const info of plugins) {
    await run(info, {}, "");
    if (Object.keys(turned(info, {})).length) await run(info, turned(info, {}), ", options the other way");
    for (const o of info.options.filter(o => o.type === SELECT)) for (const { value } of o.options) if (JSON.stringify(value) !== JSON.stringify(o.default)) await run(info, { [o.key]: value }, `, ${o.key}: ${value}`);
}
await run(EVERYTHING, {}, "");
ok("the plugins that draw in rows", plugins.length >= 9, plugins.map(p => p.name).join(", "));
check("each shows something here, so this looks at it", plugins.map(p => p.name).filter(n => !drew.has(n)), []);
check("after every change the rows are right", [...new Set(old)], []);
check("what only the first account may see is on the screen while it is there", OWN.filter(w => !ownShown.has(w)), []);
check("and nothing of it once another account is there", [...new Set(kept)], []);
check("nothing goes wrong", [...new Set(broken)], []);
// A change that never changes a row would prove nothing.
check("every change has a name of its own", CHANGES.length, moved.size);
check("every change changes a row of some plugin", [...moved].filter(([, by]) => !by.size).map(([what]) => what), []);
Date.now = real;
done();
