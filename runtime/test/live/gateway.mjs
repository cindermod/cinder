// The gateway: one JSON or ETF connection per client, compressed the way it asks for.
import { randomBytes } from "node:crypto";
import zlib from "node:zlib";
import { PERM, publicUser, without } from "./data.mjs";
import { decode, encode } from "./etf.mjs";

export const REPLAY = 500;      // events kept for a RESUME

/** Murmur3 (x86, 32 bits): Discord names a member list by it. */
export function murmur3(text) {
    const b = Buffer.from(text), n = b.length & ~3;
    const mix = k => Math.imul(((k = Math.imul(k, 0xcc9e2d51)) << 15) | (k >>> 17), 0x1b873593);
    let h = 0;
    for (let i = 0; i < n; i += 4) {
        h ^= mix(b.readInt32LE(i));
        h = (Math.imul((h << 13) | (h >>> 19), 5) + 0xe6546b64) | 0;
    }
    let k = 0;
    for (let i = b.length - 1; i >= n; i--) k = k << 8 | b[i];
    if (b.length > n) h ^= mix(k);
    h ^= b.length;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
}

/** The rollouts that decide whether an account may use this client: the made-up one may. Every other experiment is off. */
const ACCESS = ["2026-11-phoenix-app-access", "2026-12-phoenix-app-access-desktop", "2026-11-phoenix-rollout", "2026-12-phoenix-rollout-desktop"];

/** Experiments as READY has them: by kind of unit (1 is a user), then by unit; one is [hash of its name, variant, ...]. */
export function experiments(user, names = ACCESS) {
    return { assignments: { 1: { [user]: { evaluation_id: "fake", assignments: names.map(n => [murmur3(n), 1, null, 0, 1, null, null]) } } } };
}

export function listId(guild, channel) {
    const o = channel.permission_overwrites ?? [];
    if (!o.some(x => x.id === guild.id && BigInt(x.deny) & PERM.VIEW)) return "everyone";
    const parts = o.flatMap(x => BigInt(x.allow) & PERM.VIEW ? [`allow:${x.id}`] : BigInt(x.deny) & PERM.VIEW ? [`deny:${x.id}`] : []);
    return String(murmur3(parts.sort().join(",")));
}

export class Gateway {
    clients = new Set();
    sessions = new Map();
    voiceSession = null;

    constructor(world, log) {
        this.world = world;
        this.log = log;
    }

    connect(ws, url) {
        const query = new URL(url, "wss://gateway.discord.gg").searchParams;
        const client = new Client(this, ws, query.get("encoding") ?? "json", query.get("compress"));
        this.clients.add(client);
        ws.on("close", code => {
            this.clients.delete(client);
            client.end();
            this.log("gateway", `closed ${code}`);
        });
    }

    /** Sends an event to every client that is logged in. Returns how many got it. */
    dispatch(t, d) {
        let n = 0;
        for (const s of this.sessions.values()) if (s.client) {
            s.client.dispatch(t, d);
            n++;
        } else s.keep(t, d);
        return n;
    }

    member(guild, m) {
        const { user_id, ...rest } = m;
        return { ...rest, user: publicUser(this.world.users.get(user_id)) };
    }

    presence(id, guild) {
        const p = this.world.presences.get(id);
        return { ...p, ...guild ? { guild_id: guild } : {} };
    }

    ready(session, caps) {
        const w = this.world, me = w.me;
        const users = new Map(w.others.map(u => [u.id, publicUser(u)]));
        const { bio, ...self } = me;
        const guilds = w.guilds.map(g => {
            const { channels, roles, emojis, stickers, threads, members, joined_at, premium_subscription_count, stage_instances, guild_scheduled_events, version } = g;
            const properties = without(g, "channels", "roles", "emojis", "stickers", "threads", "members", "joined_at", "premium_subscription_count", "stage_instances", "guild_scheduled_events", "soundboard_sounds", "version");
            return { id: g.id, data_mode: "full", properties, channels, roles, emojis, stickers, threads, joined_at, premium_subscription_count, stage_instances, guild_scheduled_events, version, member_count: members.length, large: false, lazy: true, activity_instances: [] };
        });
        return { v: 9, user: { ...self, bio }, users: [...users.values()], guilds,
            merged_members: w.guilds.map(g => g.members.filter(m => m.user_id === me.id)),
            private_channels: w.dms.map(({ recipients, ...c }) => c), relationships: w.relationships.map(({ user, ...r }) => r),
            read_state: { entries: [...w.reads.values()], partial: false, version: 1 },
            user_guild_settings: { entries: [...w.guildSettings.values()], partial: false, version: 1 },
            user_settings_proto: w.settings[1].toString("base64"), notes: w.notes,
            sessions: [{ session_id: session.id, status: "online", client_info: { client: "desktop", os: "linux", version: 0 }, activities: [], active: true }],
            session_id: session.id, session_type: "normal", static_client_session_id: session.id, resume_gateway_url: "wss://gateway.discord.gg", auth_session_id_hash: randomBytes(32).toString("base64"),
            analytics_token: "fake.analytics.token", country_code: "US", geo_ordered_rtc_regions: ["rotterdam"], experiments: [], guild_experiments: [], apex_experiments: experiments(me.id), api_code_version: 1, connected_accounts: [], pending_payments: [],
            guild_join_requests: [], consents: { personalization: { consented: false }, usage_statistics: { consented: false } }, friend_suggestion_count: 0, tutorial: null, notification_settings: { flags: 0 },
            broadcaster_user_ids: [], auth: { authenticator_types: [] }, explicit_content_scan_version: 2, _trace: ["[\"rig\",{\"micros\":1}]"], av_sf_protocol_floor: -1, feature_flags: { disabled_gateway_events: [], disabled_functions: [] }, lobbies: [], linked_users: [], user_application_profiles: {}, ...w.ready };
    }

    supplemental() {
        const w = this.world;
        const online = p => p.status !== "offline";
        return { guilds: w.guilds.map(g => ({ id: g.id, voice_states: w.voice.filter(v => v.guild_id === g.id && v.channel_id).map(({ guild_id, ...v }) => v), activity_instances: [], embedded_activities: [] })),
            merged_members: w.guilds.map(g => g.members.filter(m => w.voice.some(v => v.guild_id === g.id && v.user_id === m.user_id))),
            merged_presences: { friends: w.relationships.filter(r => r.type === 1).map(r => this.flat(r.id)).filter(online), guilds: w.guilds.map(g => g.members.filter(m => m.user_id !== w.me.id).map(m => this.flat(m.user_id)).filter(online)) },
            lazy_private_channels: [], disclose: [], game_invites: [] };
    }

    flat(id) {
        return { ...without(this.world.presences.get(id), "user"), user_id: id };
    }

    memberList(guild, channel) {
        const w = this.world;
        const seen = guild.members.filter(m => w.sees(guild, channel, m));
        const hoisted = guild.roles.filter(r => r.hoist).sort((a, b) => b.position - a.position);
        const groups = new Map([...hoisted.map(r => [r.id, []]), ["online", []], ["offline", []]]);
        for (const m of seen) {
            const off = w.presences.get(m.user_id).status === "offline";
            groups.get(off ? "offline" : hoisted.find(r => m.roles.includes(r.id))?.id ?? "online").push(m);
        }
        const name = m => (m.nick ?? w.users.get(m.user_id).global_name).toLowerCase();
        const items = [], counts = [];
        for (const [id, list] of groups) if (list.length) {
            counts.push({ id, count: list.length });
            items.push({ group: { id, count: list.length } });
            for (const m of list.sort((a, b) => name(a) < name(b) ? -1 : 1)) items.push({ member: { ...this.member(guild, m), presence: this.presence(m.user_id) } });
        }
        return { items, groups: counts, online: seen.length - (groups.get("offline").length), all: seen.length };
    }
}

class Session {
    seq = 0;
    past = [];
    client = null;
    id = randomBytes(16).toString("hex");

    keep(t, d) {
        const p = { op: 0, s: ++this.seq, t, d };
        this.past.push(p);
        if (this.past.length > REPLAY) this.past.shift();
        return p;
    }
}

class Client {
    constructor(gateway, ws, encoding, compress) {
        Object.assign(this, { gateway, ws, encoding, compress, session: null, lists: new Map() });
        const c = zlib.constants;
        if (compress === "zstd-stream") this.deflate = zlib.createZstdCompress({ flush: c.ZSTD_e_flush });
        else if (compress === "zlib-stream") this.deflate = zlib.createDeflate({ flush: c.Z_SYNC_FLUSH });
        this.queue = Promise.resolve();
        gateway.log("gateway", `open encoding=${encoding} compress=${compress}`);
        ws.on("message", (data, text) => {
            let p;
            try {
                p = text || this.encoding === "json" ? JSON.parse(data.toString()) : decode(data);
            } catch (e) {
                return gateway.log("gateway", `unreadable frame: ${e.message}`);
            }
            this.receive(p);
        });
        this.send({ op: 10, s: null, t: null, d: { heartbeat_interval: 41250, _trace: ["[\"rig\",{\"micros\":0}]"] } });
    }

    end() {
        if (this.session?.client === this) this.session.client = null;
        this.deflate?.destroy();
    }

    send(p) {
        const data = this.encoding === "etf" ? encode(p) : Buffer.from(JSON.stringify(p));
        if (!this.deflate) return this.ws.send(this.encoding === "etf" ? data : data.toString());
        // one stream for the whole connection: each message is written and flushed before the next
        this.queue = this.queue.then(() => new Promise(done => {
            const parts = [], take = d => parts.push(d), z = this.deflate;
            const finish = () => {
                z.off("data", take);
                if (parts.length) this.ws.send(Buffer.concat(parts));
                done();
            };
            if (z.destroyed) return done();
            z.on("data", take);
            z.write(data, () => setImmediate(finish));
        }));
    }

    dispatch(t, d) {
        if (this.session) this.send(this.session.keep(t, d));       // (none before the login, and after another connection took it)
    }

    receive({ op, d }) {
        const g = this.gateway;
        g.log("sent", null, { op, d: d?.token ? { ...d, token: "(hidden)" } : d });
        const h = this[`op${op}`];
        if (!h) return g.log("missing", `gateway op ${op} ${JSON.stringify(d)?.slice(0, 300)}`);
        try {
            h.call(this, d);
        } catch (e) {
            g.log("missing", `gateway op ${op} failed here: ${e.stack}`);
        }
    }

    op1() { this.send({ op: 11, s: null, t: null, d: null }); }
    op40() { this.op1(); }

    op2(d) {
        const g = this.gateway;
        if (this.session) g.sessions.delete(this.session.id);       // logging in again on the same connection
        const s = this.session = new Session();
        s.client = this;
        g.sessions.set(s.id, s);
        this.dispatch("READY", g.ready(s, d?.capabilities ?? 0));
        this.dispatch("READY_SUPPLEMENTAL", g.supplemental());
    }

    op3(d) {
        const p = this.gateway.world.presences.get(this.gateway.world.me.id);
        p.status = d?.status ?? p.status;
        p.activities = d?.activities ?? [];
        if (this.session) this.dispatch("SESSIONS_REPLACE", [{ session_id: this.session.id, status: p.status, client_info: { client: "desktop", os: "linux", version: 0 }, activities: p.activities, active: true }]);
    }

    /** Joining, moving and leaving a voice channel: the state is answered, the voice server doesn't exist. */
    op4(d) {
        const g = this.gateway, w = g.world;
        const state = w.voiceState(d.guild_id, d.channel_id, w.me, { session_id: this.session?.id, self_mute: !!d.self_mute, self_deaf: !!d.self_deaf, self_video: !!d.self_video });
        const joined = d.channel_id && !w.voice.some(v => v.user_id === w.me.id && v.channel_id === d.channel_id);
        w.voice = w.voice.filter(v => v.user_id !== w.me.id);
        if (d.channel_id) w.voice.push(state);
        const guild = w.guild(d.guild_id), me = guild?.members.find(m => m.user_id === w.me.id);
        g.dispatch("VOICE_STATE_UPDATE", { ...state, ...me ? { member: g.member(guild, me) } : {} });
        if (joined) g.dispatch("VOICE_SERVER_UPDATE", { token: "fake", guild_id: d.guild_id, ...d.guild_id ? {} : { channel_id: d.channel_id }, endpoint: "rig.discord.media:443" });
    }

    op5() { /* asks how the voice server is */ }

    op6(d) {
        const s = this.gateway.sessions.get(d?.session_id);
        if (!s || s.seq - d.seq > s.past.length) return this.send({ op: 9, s: null, t: null, d: false });
        if (s.client && s.client !== this) s.client.session = null;
        this.session = s;
        s.client = this;
        for (const p of s.past.filter(p => p.s > d.seq)) this.send(p);
        this.dispatch("RESUMED", { _trace: [] });
    }

    op8(d) {
        const g = this.gateway, w = g.world;
        for (const id of [d.guild_id].flat()) {
            const guild = w.guild(id);
            if (!guild) continue;
            const wanted = d.user_ids ? [d.user_ids].flat() : null, query = d.query?.toLowerCase();
            const found = guild.members.filter(m => wanted ? wanted.includes(m.user_id) : (m.nick ?? "").toLowerCase().startsWith(query ?? "") || w.users.get(m.user_id).global_name.toLowerCase().startsWith(query ?? "")).slice(0, d.limit || 1000);
            this.dispatch("GUILD_MEMBERS_CHUNK", { guild_id: id, members: found.map(m => g.member(guild, m)), presences: d.presences ? found.map(m => g.presence(m.user_id)) : undefined, not_found: wanted?.filter(x => !guild.members.some(m => m.user_id === x)) ?? [], chunk_index: 0, chunk_count: 1, nonce: d.nonce ?? undefined });
        }
    }

    op13(d) { /* opens a private conversation: is there a call? never one that the control port didn't start */ }

    op14(d) {
        const g = this.gateway, guild = g.world.guild(d.guild_id);
        if (!guild) return;
        for (const [id, ranges] of Object.entries(d.channels ?? {})) {
            const channel = guild.channels.find(c => c.id === id) ?? guild.channels.find(c => c.id === guild.threads.find(t => t.id === id)?.parent_id);
            if (channel) this.list(guild, channel, ranges);
        }
        for (const id of d.thread_member_lists ?? []) {
            const t = guild.threads.find(x => x.id === id);
            if (t) this.dispatch("THREAD_MEMBER_LIST_UPDATE", { guild_id: guild.id, thread_id: id, members: t.member_ids_preview.map(u => ({ id, user_id: u, flags: 0, join_timestamp: t.thread_metadata.create_timestamp, member: g.member(guild, guild.members.find(m => m.user_id === u)), presence: g.presence(u) })) });
        }
        if (d.threads && !this.threads?.has(guild.id)) {
            (this.threads ??= new Set()).add(guild.id);
            this.dispatch("THREAD_LIST_SYNC", { guild_id: guild.id, threads: guild.threads, members: guild.threads.map(t => t.member), most_recent_messages: [] });
        }
    }

    list(guild, channel, ranges) {
        const l = this.gateway.memberList(guild, channel);
        this.lists.set(guild.id, { channel, ranges });
        this.dispatch("GUILD_MEMBER_LIST_UPDATE", { guild_id: guild.id, id: listId(guild, channel), member_count: l.all, online_count: l.online, groups: l.groups, ops: ranges.map(([a, b]) => ({ op: "SYNC", range: [a, b], items: l.items.slice(a, b + 1) })) });
    }

    op37(d) {
        for (const [id, s] of Object.entries(d?.subscriptions ?? {})) this.op14({ ...s, guild_id: id });
    }

    op31(d) { for (const id of d?.guild_ids ?? []) this.dispatch("SOUNDBOARD_SOUNDS", { guild_id: id, soundboard_sounds: this.gateway.world.guild(id)?.soundboard_sounds ?? [] }); }
    op34(d) { this.last(d); }

    last(d) {
        const w = this.gateway.world;
        this.dispatch("LAST_MESSAGES", { guild_id: d.guild_id, messages: (d.channel_ids ?? []).map(id => w.messages.get(id)?.at(-1)).filter(Boolean) });
    }

    op36() {}
    op41() {}
    op42() {}
    op43(d) {
        if (d?.guild_id) this.dispatch("CHANNEL_INFO", { guild_id: d.guild_id, channels: this.gateway.world.guild(d.guild_id)?.channels.filter(c => c.type === 2).map(c => ({ id: c.id, status: null, voice_start_time: null })) ?? [] });
    }
}
