// A pretend Discord for the real client: its REST calls, gateway and QR login, answered from a made-up
// world (world.mjs) on 127.0.0.1. The client reaches it because Windows' proxy setting (on Linux: HTTPS_PROXY)
// names this server: it asks the proxy for discord.com:443 and gets this server instead, so no name is ever looked up.
//
// This file has no way out: it only listens, and never opens a connection. runtime/test/replay_test.mjs
// checks that. A login other than the made-up one ends the run (onAlarm) and is never kept or printed.
import crypto from "node:crypto";
import http from "node:http";
import tls from "node:tls";
import zlib from "node:zlib";
import { makeAuthority } from "./cert.mjs";
import { picture, png, sizeOf } from "./pictures.mjs";
import { merge } from "./proto.mjs";
import { Socket } from "./ws.mjs";
import { makeWorld, memberList, newId, readyData, supplementalData, voiceState } from "./world.mjs";
export { png };

const API = "discord.com", GATEWAY = "gateway.discord.gg", LOGIN = "remote-auth-gateway.discord.gg";
const UPLOADS = "discord-attachments-uploads-prd.storage.googleapis.com";
const PICTURES = ["cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net", "images-ext-2.discordapp.net"];

const error = (status, code, message) => ({ status, body: { code, message } });
const NOT_FOUND = error(404, 0, "404: Not Found");

// Things the client asks for at every start that need no more than an empty answer of the right shape.
const EMPTY = [
    [/^GET \/(promotions|collectibles-collection-sequenced-offers|games\/detectable\/exclusions|sticker-packs\/directory)$/, []],
    [/^GET \/users\/@me\/(entitlements|library|collectibles-marketing|mfa\/webauthn\/credentials|applications\/\d+\/entitlements|billing\/(payment-sources|subscriptions|entitlements)|mentions|sessions|connections|burst-credits)$/, []],
    [/^GET \/(users\/@me\/guilds\/premium\/subscriptions|store\/published-listings\/skus)$/, []],
    [/^GET \/auth\/sessions$/, { user_sessions: [] }],
    [/^GET \/guilds\/\d+\/(scheduled-events|welcome-screen|entitlements|webhooks|integrations|templates)$/, []],
    [/^GET \/sticker-packs$/, { sticker_packs: [] }],
    [/^GET \/soundboard-default-sounds$/, []],
    [/^GET \/users\/@me\/affinities\/(guilds|v2\/users|users)$/, { guild_affinities: [], user_affinities: [], inverse_user_affinities: [] }],
    [/^GET \/users\/@me\/saved-messages$/, { saved_messages: [], bookmark_ids: [] }],
    [/^GET \/quests\/@me$/, { quests: [], excluded_quests: [], quest_enrollment_blocked_until: null }],
    [/^GET \/gifs\/trending$/, { categories: [], gifs: [] }],
    [/^GET \/gifs\/(search|trending-search|suggest|trending-gifs)$/, []],
    [/^GET \/users\/@me\/(badges|referrals\/eligibility|billing\/checkout-recovery)$/, {}],
    [/^GET \/users\/@me\/survey$/, { survey: null }],
    [/^GET \/quests\/(decision|get-decisions)$/, { decisions: [], quest: null }],
    [/^GET \/content-inventory\/users\/@me/, { entries: [], request_id: "made-up", impression_capping: [] }],
    [/^GET \/partner-sdk\/storefront-config$/, {}],
    [/^GET \/auth\/location-metadata$/, { consent_required: false, country_code: "SE", promotional_email_opt_in: { required: false, pre_checked: false } }],
    [/^GET \/apex\/experiments$/, { assignments: {}, fingerprint: "made-up" }],
];

const UNPACK = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync };

// Text fields and files of a multipart body.
function multipart(body, type) {
    const mark = /boundary="?([^";]+)/.exec(type)?.[1];
    if (!mark) return {};
    const out = {}, text = body.toString("latin1");
    for (const part of text.split(`--${mark}`).slice(1, -1)) {
        const at = part.indexOf("\r\n\r\n"), head = part.slice(0, at), data = part.slice(at + 4, -2);
        const name = /name="([^"]*)"/.exec(head)?.[1], file = /filename="([^"]*)"/.exec(head)?.[1];
        const bytes = Buffer.from(data, "latin1");
        out[name] = file === undefined ? bytes.toString() : Object.defineProperty({ filename: Buffer.from(file, "latin1").toString(), size: bytes.length }, "data", { value: bytes });
    }
    return out;
}

const kindOf = data => { const s = data.subarray(0, 4).toString("latin1"); return s === "\x89PNG" ? "image/png" : s === "GIF8" ? "image/gif" : s.startsWith("\xff\xd8") ? "image/jpeg" : s === "OggS" ? "audio/ogg" : "application/octet-stream"; };

export class PretendDiscord {
    // onRecord(kind, record): each request and gateway message of the client, as soon as it is there
    constructor({ world = makeWorld(), log = () => { }, onAlarm = () => { }, onRecord = () => { } } = {}) {
        this.world = world;
        this.log = log;
        this.onAlarm = onAlarm;
        this.onRecord = onRecord;
        this.authority = makeAuthority();
        // Shaped like a login (the client may read the user's id out of it), and no login anywhere.
        this.token = [Buffer.from(world.me.id).toString("base64url"), "madeup", crypto.randomBytes(24).toString("base64url")].join(".");
        this.requests = [];        // { n, at, host, method, path, query, headers, body, status, unknown }
        this.sent = [];            // what the client sent on the gateway: { at, op, d }
        this.refusedHosts = new Map();   // host -> how often: asked for, not answered
        this.extraHosts = new Map();     // host -> (request) => { status, body }
        this.rules = [];           // answers for the next requests (answerNext)
        this.uploads = new Map();  // name in the storage -> its bytes
        this.waiting = new Set();
        this.sessions = new Set();
        this.beforeReady = null;   // async () => {}: runs after IDENTIFY, before INITIAL_GUILD (a slow server)
        this.http = http.createServer((q, r) => this.serve(q, r));
        this.http.on("upgrade", (q, s, head) => this.upgrade(q, s, head));
        this.proxy = http.createServer((q, r) => { r.writeHead(403); r.end(); });   // nothing over plain http
        this.proxy.on("connect", (q, s, head) => this.tunnel(q, s, head));
        this.sockets = new Set();
        this.proxy.on("connection", s => { this.sockets.add(s); s.on("close", () => this.sockets.delete(s)); s.on("error", () => { }); });
    }

    // Always on loopback; there is no option for another address.
    async listen(port = 0) {
        await new Promise((done, fail) => this.proxy.once("error", fail).listen(port, "127.0.0.1", done));
        return this.port = this.proxy.address().port;
    }
    async close() {
        for (const s of this.sockets) s.destroy();
        await new Promise(done => this.proxy.close(done));
    }

    hosts() { return [API, GATEWAY, LOGIN, UPLOADS, ...PICTURES, ...this.extraHosts.keys()]; }

    tunnel(req, socket, head) {
        const host = req.url.replace(/:\d+$/, "").toLowerCase();
        if (!this.hosts().includes(host)) {
            this.refusedHosts.set(host, (this.refusedHosts.get(host) ?? 0) + 1);
            return socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        }
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.unshift(head);
        const { key, cert } = this.authority.forHost(host);
        const secure = new tls.TLSSocket(socket, { isServer: true, key, cert, ALPNProtocols: ["http/1.1"] });
        secure.on("error", e => this.log(`tls with ${host}: ${e.code ?? e.message}`));   // the client doesn't trust the certificate: seen here
        secure.replayHost = host;
        this.http.emit("connection", secure);
    }

    // ---- what a check uses

    // Sends the client a gateway event.
    async emit(t, d) { await Promise.all([...this.sessions].map(s => s.dispatch(t, d))); }
    // A message by somebody else, as the client gets it.
    async say(channelId, content, more) {
        const m = this.world.addMessage(channelId, content, more), { guild_id, member } = this.origin(m);
        await this.emit("MESSAGE_CREATE", { ...m, guild_id, member });
        return m;
    }
    // The server of a message, and its author there without the user (as an event has it).
    origin(m) {
        const g = this.world.guildOf(m.channel_id), { user: _, ...member } = g && this.world.memberOf(g, m.author) || {};
        return { guild_id: g?.id, member: member.user_id && member };
    }
    async edit(m, content, more) {
        Object.assign(m, { content, edited_timestamp: new Date().toISOString() }, more);
        await this.emit("MESSAGE_UPDATE", { ...m, ...this.origin(m) });
        return m;
    }
    async remove(m) {
        this.world.messages.set(m.channel_id, this.world.messages.get(m.channel_id).filter(x => x.id !== m.id));
        await this.emit("MESSAGE_DELETE", { id: m.id, channel_id: m.channel_id, guild_id: this.world.guildOf(m.channel_id)?.id });
    }
    async removeAll(list) {   // as a ban or a clean-up does
        const [{ channel_id }] = list, ids = list.map(m => m.id);
        this.world.messages.set(channel_id, this.world.messages.get(channel_id).filter(x => !ids.includes(x.id)));
        await this.emit("MESSAGE_DELETE_BULK", { ids, channel_id, guild_id: this.world.guildOf(channel_id)?.id });
    }
    // emoji: a character, or an emoji of a server. by: who reacts (me: the account that is signed in).
    async react(m, emoji, by = this.world.friends[0], { off = false } = {}) {
        const key = typeof emoji === "string" ? { id: null, name: emoji } : { id: emoji.id, name: emoji.name, animated: !!emoji.animated }, mine = by.id === this.world.me.id;
        m.reactions ??= [];
        let r = m.reactions.find(x => x.emoji.id === key.id && x.emoji.name === key.name);
        if (!r) m.reactions.push(r = { emoji: key, count: 0, count_details: { burst: 0, normal: 0 }, burst_colors: [], me: false, me_burst: false, burst_me: false, burst_count: 0 });
        r.count_details.normal = r.count += off ? -1 : 1;
        if (mine) r.me = !off;
        if (r.count <= 0) m.reactions.splice(m.reactions.indexOf(r), 1);
        const { guild_id, member } = this.origin({ ...m, author: by });
        await this.emit(off ? "MESSAGE_REACTION_REMOVE" : "MESSAGE_REACTION_ADD", { user_id: by.id, channel_id: m.channel_id, message_id: m.id, guild_id, emoji: key, burst: false, type: 0,
            ...(off ? {} : { member: member && { ...member, user: by }, message_author_id: m.author.id, burst_colors: [] }) });
    }
    async typing(channelId, who) {
        const g = this.world.guildOf(channelId);
        await this.emit("TYPING_START", { channel_id: channelId, guild_id: g?.id, user_id: who.id, timestamp: Math.floor(Date.now() / 1000), member: g && this.world.memberOf(g, who) });
    }
    // status: online, idle, dnd or offline. activities: as in world.mjs.
    async presence(who, status, activities) {
        const { world } = this;
        world.statuses.set(who.id, status);
        if (activities) world.activities.set(who.id, activities);
        const p = world.presenceOf(who);
        if (world.friends.includes(who)) await this.emit("PRESENCE_UPDATE", p);
        for (const g of world.guilds) if (world.memberOf(g, who)) { await this.emit("PRESENCE_UPDATE", { ...p, guild_id: g.id }); await this.refreshMembers(g); }
    }
    // Joins or changes a voice channel; channelId null: leaves. more: self_mute, self_stream, ...
    async voice(who, channelId, more) {
        const { world } = this, before = world.guilds.find(g => g.voice_states.some(v => v.user_id === who.id)), g = channelId ? world.guildOf(channelId) : before;
        if (!g) return;
        const state = { ...voiceState(who, channelId), ...before?.voice_states.find(v => v.user_id === who.id), channel_id: channelId, ...more };
        for (const x of world.guilds) x.voice_states = x.voice_states.filter(v => v.user_id !== who.id);
        if (channelId) g.voice_states.push(state);
        await this.emit("VOICE_STATE_UPDATE", { ...state, guild_id: g.id, member: world.memberOf(g, who) });
    }
    // Changes a member: { nick, roles: [ids], ... }
    async member(g, who, change) {
        const m = Object.assign(this.world.memberOf(g, who), change);
        await this.emit("GUILD_MEMBER_UPDATE", { ...m, guild_id: g.id });
        await this.refreshMembers(g);
    }
    // Another kind of relationship: 1 friend, 2 blocked, 3 asked me, 4 I asked, 0 none. ignored: with 0, "Ignore"
    async relationship(who, type, { ignored = false } = {}) {
        const { world } = this, old = world.relationships.find(r => r.user === who);
        world.relationships = world.relationships.filter(r => r !== old);
        const entry = { id: who.id, user_id: who.id, type, nickname: null, user_ignored: ignored, is_spam_request: false, since: new Date().toISOString() };
        if (type || ignored) world.relationships.push({ user: who, type, user_ignored: ignored });
        world.friends.splice(0, Infinity, ...world.relationships.filter(r => r.type === 1).map(r => r.user));
        await this.emit(type || ignored ? old ? "RELATIONSHIP_UPDATE" : "RELATIONSHIP_ADD" : "RELATIONSHIP_REMOVE", type || ignored ? { ...entry, user: who, should_notify: type === 3 } : { id: who.id, type: old?.type ?? 1 });
    }
    // The connection to the gateway drops; the client connects again by itself.
    dropGateway() { for (const s of this.sessions) s.close(4000); }
    // The next request that `match` (a function) says yes to gets this answer: { status, body }.
    answerNext(match, answer) { this.rules.push({ match, answer }); }
    // Requests so far, from the `from`-th on.
    find(match, from = 0) { return this.requests.slice(from).filter(match); }
    // What reached this server with one of these words anywhere in it: address, headers, body, or a gateway
    // message. A body that can't be read counts as well: nobody can say what is in it.
    mentions(words, from = 0, fromSent = 0) {
        const has = text => words.some(w => text.toLowerCase().includes(w.toLowerCase()));
        return [...this.requests.slice(from).filter(q => q.packed || has(q.text)).map(q => `${q.method} ${q.path.replace(/\d{15,}/g, ":id")}${q.packed ? " (unreadable)" : ""}`),
            ...this.sent.slice(fromSent).filter(m => has(JSON.stringify(m.d))).map(m => `gateway op ${m.op}`)];
    }
    // The first request (from the `from`-th on) that fits, or undefined after `ms`.
    waitFor(match, { ms = 10000, from = 0 } = {}) { return this.waitUntil(() => this.find(match, from)[0], ms); }
    waitUntil(look, ms = 10000) {
        const now = look();
        if (now) return Promise.resolve(now);
        return new Promise(done => {
            const w = { look, end: v => { clearTimeout(timer); this.waiting.delete(w); done(v); } };
            const timer = setTimeout(() => w.end(undefined), ms);
            this.waiting.add(w);
        });
    }
    changed() { for (const w of [...this.waiting]) { const v = w.look(); if (v) w.end(v); } }

    // ---- REST

    alarm(why) { this.log(`ALARM: ${why}`); this.onAlarm(why); }

    async serve(req, res) {
        const chunks = [];
        try { for await (const c of req) chunks.push(c); } catch { return; }
        let raw = Buffer.concat(chunks), packed = false;
        const host = req.socket.replayHost, type = req.headers["content-type"] ?? "", coding = req.headers["content-encoding"];
        if (coding && raw.length) try { raw = UNPACK[coding](raw); } catch { packed = true; }
        const url = new URL(req.url, `https://${host}`);
        let body = null;
        if (host === UPLOADS) { body = { bytes: raw.length }; this.uploads.set(decodeURIComponent(url.pathname.slice(1)), raw); }
        else if (type.startsWith("multipart/")) { body = multipart(raw, type); if (body.payload_json) body = { ...JSON.parse(body.payload_json), files: Object.values(body).filter(v => v.filename) }; }
        else if (raw.length) try { body = JSON.parse(raw); } catch { body = { unreadable: raw.length }; }
        const entry = { n: this.requests.length, at: Date.now(), host, method: req.method, path: decodeURIComponent(url.pathname).replace(/^\/api\/v\d+/, ""), query: Object.fromEntries(url.searchParams), body };
        const { authorization: login, cookie: _, ...headers } = req.headers;
        entry.headers = headers;
        // Everything of the request as text, for mentions(); not written to the files of a run.
        Object.defineProperty(entry, "text", { writable: true, value: `${req.url}\n${decodeURIComponent(url.pathname)}\n${JSON.stringify(entry.query)}\n${JSON.stringify(headers)}\n${raw.toString()}\n${body && host !== UPLOADS ? JSON.stringify(body) : ""}` });
        Object.defineProperty(entry, "packed", { value: packed });
        let answer;
        if (entry.path.startsWith("/auth/")) { entry.body = null; entry.text = ""; }   // a typed password is never kept
        if (login && login !== this.token) {   // whichever host it was for
            entry.body = null;
            entry.text = "";
            this.alarm("a request came with a login that isn't the made-up one");
            answer = error(401, 0, "401: Unauthorized");
        } else {
            const i = this.rules.findIndex(r => r.match(entry));
            if (i >= 0) answer = this.rules.splice(i, 1)[0].answer;
            else if (this.extraHosts.has(host)) answer = this.extraHosts.get(host)(entry);
            else if (PICTURES.includes(host)) answer = this.picture(entry);
            else if (host === UPLOADS) answer = { status: 200 };
            else answer = this.answer(entry, !!login);
        }
        if (!answer) { entry.unknown = true; answer = NOT_FOUND; }
        entry.status = answer.status;
        const { body: out } = answer;
        const data = out === undefined ? Buffer.alloc(0) : Buffer.isBuffer(out) ? out : Buffer.from(JSON.stringify(out));
        res.writeHead(answer.status, { "Content-Type": answer.type ?? (Buffer.isBuffer(out) ? "image/png" : "application/json"), "Content-Length": data.length, Date: new Date().toUTCString() });
        res.end(data);
        this.requests.push(entry);   // after the answer: a check that waits for it sees a finished request
        this.onRecord("request", entry);
        this.changed();
        await answer.after?.();
    }

    // The CDN: files of the world, lists the client loads from there, and a drawn picture for all else.
    picture({ host, path, query }) {
        const file = this.world.files.get(host + path) ?? this.world.files.get(`cdn.discordapp.com${path}`);
        if (file) return { status: 200, body: file.body, type: file.type };
        if (/^\/changelogs\/config/.test(path)) return { status: 200, body: Buffer.from("{}"), type: "application/json" };
        if (/^\/detectables\//.test(path)) return { status: 200, body: Buffer.from("[]"), type: "application/json" };
        if (/\.(json|svg|lottie|riv|ogg|mp3|mp4|webm|wasm)$/.test(path)) return undefined;
        const size = Math.min(Number(query.size ?? query.width) || 128, 512);
        return { status: 200, body: picture(path.split("/").at(-1).replace(/\.\w+$/, ""), size, Math.min(Number(query.height) || size, 512), { round: /^\/(emojis|stickers)\//.test(path) }) };
    }

    // undefined: not known here. It is answered with 404 and listed at the end of a run.
    answer({ method, path, query, body }, signedIn) {
        const { world } = this, ok = b => ({ status: 200, body: b }), done = { status: 204 };
        const key = `${method} ${path}`;
        let m;
        if (key === "POST /users/@me/remote-auth/login") return ok({ encrypted_token: this.encryptedToken });
        if (key === "POST /science" || key === "POST /track" || key === "POST /users/@me/meaningfully-online") return done;
        if (key === "GET /experiments") return ok({ fingerprint: "made-up", assignments: [], guild_experiments: [] });
        if (key === "GET /gateway") return ok({ url: `wss://${GATEWAY}` });
        for (const [match, empty] of EMPTY) if (match.test(key)) return ok(empty);
        if (!signedIn) return undefined;
        if (key === "GET /users/@me") return ok(world.me);
        if (key === "POST /users/@me/billing/user-offer") return NOT_FOUND;   // there is none
        if (key === "POST /attachments/refresh-urls") return ok({ refreshed_urls: (body?.attachment_urls ?? []).map(u => ({ original: u, refreshed: u })) });
        if (key === "GET /applications/public") return ok([query.application_ids ?? []].flat().map(x => ({ id: x, name: "Made-up application", description: "", icon: null, bot_public: true, type: null, flags: 0, verify_key: "" })));
        if (path === "/users/@me/settings-proto/1") {
            if (method === "PATCH" && body?.settings) world.settings = merge(world.settingsProto(), Buffer.from(body.settings, "base64"));
            return ok({ settings: world.settingsProto().toString("base64") });
        }
        if (m = /^\/users\/@me\/settings-proto\/\d$/.exec(path)) return ok({ settings: body?.settings ?? "" });
        if (m = /^GET \/users\/(\d+)$/.exec(key)) return (u => u && ok(u))(world.everybody.find(u => u.id === m[1]));
        if (m = /^(GET|PUT) \/users\/@me\/notes\/(\d+)$/.exec(key)) {
            if (m[1] === "GET") return world.notes.has(m[2]) ? ok({ user_id: world.me.id, note_user_id: m[2], note: world.notes.get(m[2]) }) : error(404, 10013, "Unknown User");
            world.notes.set(m[2], body?.note ?? "");
            return { ...done, after: () => this.emit("USER_NOTE_UPDATE", { id: m[2], note: body?.note ?? "" }) };
        }
        if (m = /^(GET|PUT|DELETE) \/users\/@me\/relationships\/(\d+)$/.exec(key)) {
            const who = world.everybody.find(u => u.id === m[2]);
            return who && { ...done, after: () => this.relationship(who, m[1] === "DELETE" ? 0 : body?.type ?? 1) };
        }
        if (key === "POST /users/@me/channels") {
            const to = body?.recipients ?? [body?.recipient_id], old = world.dms.find(c => c.recipient_ids.length === to.length && to.every(x => c.recipient_ids.includes(x)));
            const c = old ?? { id: newId(), type: to.length > 1 ? 3 : 1, recipients: to.map(x => world.user(x)), recipient_ids: to, last_message_id: null, flags: 0, is_spam: false };
            if (!old) world.dms.push(c);
            return { ...ok(c), after: () => old ? undefined : this.emit("CHANNEL_CREATE", c) };
        }
        if (m = /^GET \/users\/(\d+)\/relationships$/.exec(key)) return ok([]);
        if (m = /^GET \/users\/(\d+)\/profile$/.exec(key)) {
            const user = world.everybody.find(u => u.id === m[1]), shared = user && world.guilds.filter(g => world.memberOf(g, user)), g = query.guild_id && world.guild(query.guild_id);
            const { user: _, ...member } = g && world.memberOf(g, user) || {};
            return user && ok({ user: { ...user, bio: user.bio ?? "" }, user_profile: { bio: user.bio ?? `Hello, ${user.global_name} here`, accent_color: null, pronouns: "they/them", theme_colors: null, popout_animation_particle_type: null, emoji: null, profile_effect: null },
                badges: [], guild_badges: [], widgets: [], connected_accounts: world.friends.includes(user) ? [{ type: "github", id: "1", name: user.username.replace(".", "-"), verified: true, metadata: {} }] : [], application_role_connections: [],
                mutual_guilds: shared.map(x => ({ id: x.id, nick: world.memberOf(x, user).nick })), mutual_friends_count: 1, mutual_friends: user === world.me ? [] : [world.friends.find(f => f !== user)],
                premium_type: 0, premium_since: null, premium_guild_since: null, profile_themes_experiment_bucket: 4, legacy_username: null, ...(member.user_id ? { guild_member: { ...member, user }, guild_member_profile: { guild_id: g.id, bio: "", pronouns: "", banner: null, accent_color: null, theme_colors: null, popout_animation_particle_type: null, emoji: null, profile_effect: null } } : {}) });
        }
        if (method === "GET" && /application-command-index$/.test(path)) return ok({ applications: world.commands.map(c => c.application), application_commands: world.commands.flatMap(c => c.commands), version: "1" });
        if (m = /^GET \/(guilds|channels)\/(\d+)\/messages\/search$/.exec(key)) return ok(this.search(m[1] === "guilds" ? world.guild(m[2])?.channels.map(c => c.id) ?? [] : [m[2]], query));
        if (m = /^\/guilds\/(\d+)(\/.*)?$/.exec(path)) { const g = world.guilds.find(x => x.id === m[1]); return g ? this.guild(method, g, m[2] ?? "", query, body) : error(404, 10004, "Unknown Guild"); }
        if (m = /^GET \/invites\/([\w-]+)$/.exec(key)) { const [g] = world.guilds; return ok({ type: 0, code: m[1], expires_at: null, flags: 0, guild: g.properties, guild_id: g.id, channel: { id: g.channels[1].id, type: 0, name: g.channels[1].name }, approximate_member_count: g.member_count, approximate_presence_count: memberList(world, g).online }); }
        if (m = /^\/channels\/(\d+)(\/.*)?$/.exec(path)) return world.findChannel(m[1]) ? this.channel(method, m[1], m[2] ?? "", query, body) : error(404, 10003, "Unknown Channel");
        return undefined;
    }

    guild(method, g, rest, query, body) {
        const { world } = this, ok = b => ({ status: 200, body: b }), key = `${method} ${rest}`;
        let m;
        if (key === "GET ") return ok({ ...g.properties, roles: g.roles, emojis: g.emojis, stickers: g.stickers });
        if (key === "GET /channels") return ok(g.channels);
        if (key === "GET /roles/member-counts") return ok(Object.fromEntries(g.roles.map(r => [r.id, g.members.filter(x => x.roles.includes(r.id)).length])));
        if (key === "GET /bans" || key === "GET /invites" || key === "GET /emojis" || key === "GET /stickers") return ok(rest === "/emojis" ? g.emojis : rest === "/stickers" ? g.stickers : []);
        if (m = /^\/members\/(\d+|@me)$/.exec(rest)) {
            const who = m[1] === "@me" ? world.me : world.everybody.find(u => u.id === m[1]), member = who && world.memberOf(g, who);
            if (!member) return error(404, 10007, "Unknown Member");
            if (method === "PATCH") return { ...ok({ ...member, ...body }), after: () => this.member(g, who, body) };
            if (method === "GET") return ok(member);
        }
        if (m = /^(PUT|DELETE) \/members\/(\d+)\/roles\/(\d+)$/.exec(key)) {
            const who = world.user(m[2]), { roles } = world.memberOf(g, who);
            return { status: 204, after: () => this.member(g, who, { roles: m[1] === "PUT" ? [...new Set([...roles, m[3]])] : roles.filter(r => r !== m[3]) }) };
        }
        return undefined;
    }

    // Messages of these channels that fit, newest first, 25 at a time.
    search(channels, query) {
        const words = (query.content ?? "").toLowerCase(), from = [query.author_id ?? []].flat();
        const hits = channels.flatMap(c => this.world.messages.get(c) ?? []).filter(x => x.content.toLowerCase().includes(words) && (!from.length || from.includes(x.author.id)) && (!query.pinned || x.pinned))
            .sort((a, b) => BigInt(a.id) < BigInt(b.id) ? 1 : -1), at = Number(query.offset ?? 0);
        return { analytics_id: "made-up", doing_deep_historical_index: false, total_results: hits.length, messages: hits.slice(at, at + 25).map(x => [{ ...x, hit: true }]), threads: [], members: [] };
    }

    channel(method, id, rest, query, body) {
        const { world } = this, ok = b => ({ status: 200, body: b }), done = { status: 204 };
        const list = world.messages.get(id) ?? [], guild_id = world.guildOf(id)?.id;
        let m;
        if (method === "GET" && rest === "/messages") {
            const n = Math.min(Number(query.limit ?? 50), 100), older = (a, b) => BigInt(a) < BigInt(b);
            let page = list;
            if (query.before) page = page.filter(x => older(x.id, query.before));
            if (query.after) page = page.filter(x => older(query.after, x.id)).slice(0, n);
            if (query.around) { const i = Math.max(0, page.findIndex(x => !older(x.id, query.around)) - (n >> 1)); page = page.slice(i, i + n); }
            return ok(page.slice(-n).reverse());
        }
        if (method === "POST" && rest === "/messages") {
            // As Discord does with a body without anything to send: a cancelled message comes like this.
            if (!body?.content && !body?.attachments?.length && !body?.files?.length && !body?.sticker_ids?.length) return error(400, 50006, "Cannot send an empty message");
            const files = body.attachments?.length ? body.attachments : body.files ?? [];
            const msg = world.addMessage(id, body.content ?? "", { author: world.me, flags: body.flags ?? 0,
                attachments: files.map(f => this.uploaded(id, f)), ...(body.sticker_ids?.length ? { sticker_items: world.guilds.flatMap(g => g.stickers).filter(s => body.sticker_ids.includes(s.id)).map(({ id: sid, name, format_type }) => ({ id: sid, name, format_type })) } : {}),
                ...(body.message_reference ? { type: 19, message_reference: body.message_reference, referenced_message: list.find(x => x.id === body.message_reference.message_id) ?? null } : {}) });
            const full = { ...msg, nonce: body.nonce };
            return { ...ok(full), after: () => this.emit("MESSAGE_CREATE", { ...full, guild_id }) };
        }
        if (m = /^\/messages\/(\d+)$/.exec(rest)) {
            const msg = list.find(x => x.id === m[1]);
            if (!msg) return error(404, 10008, "Unknown Message");
            if (method === "PATCH") {
                if (!body || !Object.keys(body).length || body.content === "") return error(400, 50006, "Cannot send an empty message");
                Object.assign(msg, "content" in body ? { content: body.content } : {}, "flags" in body ? { flags: body.flags } : {}, { edited_timestamp: new Date().toISOString() });
                return { ...ok(msg), after: () => this.emit("MESSAGE_UPDATE", { ...msg, guild_id }) };
            }
            if (method === "DELETE") return { ...done, after: () => this.remove(msg) };
        }
        if (method === "POST" && rest === "/attachments") return ok({ attachments: (body?.files ?? []).map(f => {
            const name = `made-up/${newId()}/${f.filename}`;
            return { id: f.id, upload_filename: name, upload_url: `https://${UPLOADS}/${encodeURI(name)}?upload_id=made-up` };
        }) });
        if (method === "POST" && rest === "/typing") return done;
        if (method === "POST" && /\/ack$/.test(rest)) return ok({ token: null });
        if (m = /^\/messages\/(\d+)\/reactions\/([^/]+)(\/@me|\/\d+)?(\/@me)?$/.exec(rest)) {
            const msg = list.find(x => x.id === m[1]), [name, emojiId] = m[2].split(":"), found = msg?.reactions?.find(r => emojiId ? r.emoji.id === emojiId : r.emoji.name === name);
            if (!msg) return error(404, 10008, "Unknown Message");
            if (method === "GET") return ok([...(found?.me ? [world.me] : []), ...world.friends].slice(0, found?.count ?? 0));
            return { ...done, after: () => this.react(msg, emojiId ? { id: emojiId, name } : name, world.me, { off: method === "DELETE" }) };
        }
        if (m = /^\/(?:messages\/)?pins(?:\/(\d+))?$/.exec(rest)) {
            if (method === "GET") { const pins = list.filter(x => x.pinned).reverse(); return ok(rest.startsWith("/messages") ? { items: pins.map(x => ({ pinned_at: x.timestamp, message: x })), has_more: false } : pins); }
            const msg = list.find(x => x.id === m[1]);
            return msg && { ...done, after: () => this.edit(msg, msg.content, { pinned: method === "PUT", edited_timestamp: msg.edited_timestamp }) };
        }
        if (method === "GET" && rest === "/threads/search") {
            const threads = world.guildOf(id).threads.filter(t => t.parent_id === id).sort((a, b) => BigInt(a.last_message_id) < BigInt(b.last_message_id) ? 1 : -1), first = threads.map(t => world.messages.get(t.id)?.[0]).filter(Boolean);
            return ok({ threads, members: [], has_more: false, total_results: threads.length, first_messages: first, most_recent_messages: [] });
        }
        if (method === "POST" && rest === "/post-data") return ok({ threads: Object.fromEntries((body?.thread_ids ?? []).map(t => [t, { owner: world.memberOf(world.guildOf(id), world.user(world.findChannel(t).owner_id)), first_message: world.messages.get(t)?.[0] ?? null }])) });
        if (method === "GET" && rest === "") return ok(world.findChannel(id));
        if (method === "DELETE" && rest === "" && world.dms.some(c => c.id === id)) { const c = world.findChannel(id); world.dms = world.dms.filter(x => x !== c); return { ...ok(c), after: () => this.emit("CHANNEL_DELETE", c) }; }
        if (method === "GET" && /^\/(invites|webhooks|thread-members|greet)/.test(rest)) return ok([]);
        return undefined;
    }

    // An uploaded file as the attachment of the message it was sent with. Its bytes are what the CDN hands out.
    uploaded(channelId, f) {
        const data = this.uploads.get(f.uploaded_filename) ?? f.data, id = newId(), type = data ? kindOf(data) : "image/png", where = `/attachments/${channelId}/${id}/${f.filename}`;
        if (data) this.world.files.set(`cdn.discordapp.com${where}`, { type, body: data });
        return { id, filename: f.filename, size: data?.length ?? f.size ?? 1, url: `https://cdn.discordapp.com${where}`, proxy_url: `https://media.discordapp.net${where}`, content_type: type,
            ...(type.startsWith("image/") ? { width: 64, height: 64, ...(data ? sizeOf(data) : {}) } : {}), ...(f.duration_secs === undefined ? {} : { duration_secs: f.duration_secs, waveform: f.waveform }) };
    }

    // ---- gateway and QR login

    upgrade(req, socket, head) {
        const host = socket.replayHost, url = new URL(req.url, `https://${host}`);
        if (host === LOGIN) return this.login(req, socket, head);
        if (host !== GATEWAY) return socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        if (url.searchParams.get("encoding") !== "json") { this.log("the client asks for a gateway encoding this server doesn't have"); return socket.end(); }
        const session = { seq: 0, id: crypto.randomBytes(16).toString("hex") };
        const raw = (t, s, op, d) => ws.send(JSON.stringify({ t, s, op, d }));   // Discord's order of keys: Cinder looks for "t" at the front
        session.dispatch = (t, d) => raw(t, ++session.seq, 0, d);
        session.close = code => ws.close(code);
        session.watched = new Map();   // guild id -> the member list ranges the client looks at
        const ws = new Socket(req, socket, head, {
            compress: url.searchParams.get("compress"),
            onClose: () => this.sessions.delete(session),
            onText: text => {
                const { op, d } = JSON.parse(text);
                if (op === 1 || op === 40) { raw(null, null, 11, null); if (op === 1) return; }   // 40: a heartbeat with the client's state
                if (op === 2 || op === 6) {
                    if (d?.token !== this.token) { this.alarm("the gateway got a login that isn't the made-up one"); return ws.close(4004); }
                    d.token = "<the made-up login>";
                }
                const record = { at: Date.now(), op, d };
                this.sent.push(record);
                this.onRecord("gateway", record);
                this.changed();
                if (op === 2) this.identify(session, d);
                if (op === 6) raw(null, null, 9, false);   // no resuming: the client asks for everything again
                if (op === 8) this.members(session, d);
                if (op === 4) this.ownVoice(session, d);
                if (op === 14 || op === 37) this.watch(session, op === 14 ? { [d.guild_id]: d } : d.subscriptions ?? {});
            },
        });
        raw(null, null, 10, { heartbeat_interval: 41250, _trace: ["[\"made-up\"]"] });
    }

    async identify(session, d) {
        await this.beforeReady?.();
        // The server the client had open when it ended comes first, on its own. It only asks for one it still knows:
        // sent without being asked, it starts the connection over ("cache has no base for partial guilds").
        const asked = d?.client_state?.initial_guild_id, initial = this.world.guilds.find(g => g.id === asked);
        if (initial) await session.dispatch("INITIAL_GUILD", initial);
        await session.dispatch("READY", readyData(this.world, { initial: initial?.id, sessionId: session.id, resumeUrl: `wss://${GATEWAY}` }));
        await session.dispatch("READY_SUPPLEMENTAL", supplementalData(this.world));
        this.sessions.add(session);
        this.changed();
    }

    ownVoice(session, d) {
        const { world } = this;
        if (!d.channel_id && !world.guilds.some(g => g.voice_states.some(v => v.user_id === world.me.id))) return;
        this.voice(world.me, d.channel_id, { session_id: session.id, self_mute: !!d.self_mute, self_deaf: !!d.self_deaf, self_video: !!d.self_video });
    }

    // The member list at the side: the client says which rows it shows, and gets those rows and every change.
    watch(session, guilds) {
        for (const [id, { channels = {} }] of Object.entries(guilds ?? {})) {
            const g = this.world.guilds.find(x => x.id === id), ranges = Object.values(channels ?? {}).at(-1);
            if (!g || !ranges) continue;
            session.watched.set(id, ranges);
            this.sendMembers(session, g, ranges);
        }
    }
    sendMembers(session, g, ranges) {
        const { items, groups, online } = memberList(this.world, g);
        return session.dispatch("GUILD_MEMBER_LIST_UPDATE", { guild_id: g.id, id: "everyone", member_count: g.members.length, online_count: online, groups,
            ops: ranges.map(range => ({ op: "SYNC", range, items: items.slice(range[0], range[1] + 1) })) });
    }
    async refreshMembers(g) { for (const s of this.sessions) if (s.watched.has(g.id)) await this.sendMembers(s, g, s.watched.get(g.id)); }

    members(session, d) {
        for (const gid of [d.guild_id].flat()) {
            const g = this.world.guilds.find(x => x.id === gid);
            if (g) session.dispatch("GUILD_MEMBERS_CHUNK", { guild_id: gid, chunk_index: 0, chunk_count: 1, nonce: d.nonce, not_found: [],
                members: g.members.filter(m => d.user_ids ? [d.user_ids].flat().includes(m.user_id) : m.user.username.startsWith(d.query ?? "")).slice(0, d.limit || 100) });
        }
    }

    // The login screen's QR code. Here somebody "scans" it at once, so the client signs itself in and no
    // one has to type anything.
    login(req, socket, head) {
        let key, nonce;
        const say = o => ws.send(JSON.stringify(o));
        const lock = data => crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, data).toString("base64");
        const ws = new Socket(req, socket, head, { onText: text => {
            const msg = JSON.parse(text);
            if (msg.op === "heartbeat") say({ op: "heartbeat_ack" });
            if (msg.op === "init") {
                key = crypto.createPublicKey({ key: Buffer.from(msg.encoded_public_key, "base64"), format: "der", type: "spki" });
                nonce = crypto.randomBytes(32);
                say({ op: "nonce_proof", encrypted_nonce: lock(nonce) });
            }
            if (msg.op === "nonce_proof") {
                const good = [nonce.toString("base64url"), crypto.createHash("sha256").update(nonce).digest("base64url")];
                if (!good.includes(msg.nonce ?? msg.proof)) { this.log("QR login: the client's proof is another one than expected"); return ws.close(4003); }
                const { me } = this.world;
                this.encryptedToken = lock(Buffer.from(this.token));
                say({ op: "pending_remote_init", fingerprint: crypto.createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("base64url") });
                say({ op: "pending_ticket", encrypted_user_payload: lock(Buffer.from(`${me.id}:0:0:${me.username}`)) });
                say({ op: "pending_login", ticket: "made-up" });
            }
        } });
        say({ op: "hello", timeout_ms: 120000, heartbeat_interval: 41250 });
    }
}
