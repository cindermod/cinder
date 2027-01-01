// Made-up accounts for ready_rewrite_test.cpp and showhiddenchannels_ready_test.mjs: plain JavaScript that defines
// globalThis.bigReady and globalThis.oddAccount, so that both QuickJS and Node can run it. Every id and name is invented.
(() => {
    // The same numbers in every run (mulberry32).
    const dice = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const ME = "100000000000000001";
    // Real permission numbers are a dozen or so different ones, most of them above 2^32.
    const SETS = ["0", "1024", "2048", "3072", "66560", "1049600", "274877906944", "377957122048", "1071698660929", "6755399441055744", "521942715968", "2251799813685248"];

    // READY of an account in `servers` servers with `channels` channels each. overwrites: per channel; mine: my roles per server.
    // wide: names with emoji, as nearly every account has them (QuickJS then keeps the whole text with two bytes a character).
    // Of the channels `hidden` (0 to 1) can't be seen, and in `owned` servers you see everything (owner, or the administrator role).
    globalThis.bigReady = ({ servers = 99, channels = 91, roles = 100, overwrites = 8, mine = 12, hidden = 0.2, owned = 10, emojis = 90, people = 2100, wide = true, seed = 1 } = {}) => {
        const rnd = dice(seed);
        let n = 0;
        const id = () => String(200000000000000000n + BigInt(++n) * 4194304n + BigInt(rnd() * 4194304 | 0));
        const user = i => ({ id: i ? id() : ME, username: i ? `madeup.passer${i}` : "alice", global_name: `Passer ${i}`, display_name: `Passer ${i}`, discriminator: "0", avatar: null, avatar_decoration_data: null, public_flags: 0, primary_guild: null, clan: null, bot: false });
        const users = Array.from({ length: people }, (_, i) => user(i + 1)), entries = [];
        const guilds = [], merged_members = [];
        for (let g = 0; g < servers; g++) {
            const gid = id();
            const role = k => ({ id: k ? id() : gid, name: k ? `Role ${k}` : "@everyone", position: roles - k, permissions: k ? SETS[rnd() * SETS.length | 0].replace("1071698660929", "0") : "1071698660929", color: k * 99991 % 0xffffff, colors: { primary_color: 0, secondary_color: null, tertiary_color: null }, hoist: false, managed: false, mentionable: false, icon: null, unicode_emoji: null, flags: 0 });
            const list = Array.from({ length: roles }, (_, k) => role(k)), my = list.slice(1, 1 + mine).map(r => r.id);
            const rooms = [], top = id();
            for (let k = 0; k < channels; k++) {
                const cid = k ? id() : top, shut = rnd() < hidden, type = k ? k % 9 ? 0 : 2 : 4;
                const ows = [{ id: gid, type: 0, allow: "0", deny: rnd() < 0.4 || shut ? "1024" : "2048" }];
                for (let o = 1; o < overwrites; o++) {
                    const r = list[1 + (rnd() * (roles - 1) | 0)].id, ours = my.includes(r);
                    ows.push({ id: r, type: 0, allow: shut && ours ? "0" : SETS[rnd() * SETS.length | 0], deny: ours && !shut ? "0" : "2048" });
                }
                if (!shut && my.length) ows.push({ id: my[0], type: 0, allow: "1024", deny: "0" });
                rooms.push({ id: cid, type, name: wide && k % 3 === 0 ? `\u{1F4AC}\uFF5Croom-${n}` : `room-${n}`, position: k, parent_id: k ? top : null, topic: type ? null : `Made-up topic number ${n}, long enough to look like one of the real ones`, nsfw: false,
                    permission_overwrites: ows, rate_limit_per_user: 0, last_message_id: id(), flags: 0, icon_emoji: null, theme_color: null, ...(type === 2 ? { bitrate: 64000, user_limit: 0, rtc_region: null, video_quality_mode: 1 } : {}) });
                if (!type) entries.push({ id: cid, last_message_id: id(), last_pin_timestamp: "1970-01-01T00:00:00+00:00", mention_count: 0, flags: 0 });
            }
            guilds.push({ id: gid, properties: { id: gid, name: `Big Server ${g + 1}`, owner_id: g < owned / 2 ? ME : users[g % users.length].id, icon: null, description: null, features: ["COMMUNITY", "NEWS"], verification_level: 1, premium_tier: 0 },
                roles: g >= owned / 2 && g < owned ? list.map((r, k) => k === 1 ? { ...r, permissions: "8" } : r) : list, channels: rooms, threads: [], stickers: [], emojis: Array.from({ length: emojis }, (_, e) => ({ id: id(), name: `madeup_${g}_${e}`, roles: [], require_colons: true, managed: false, animated: false, available: true })),
                voice_states: [], member_count: 1234, premium_subscription_count: 0, joined_at: "2020-01-01T00:00:00.000000+00:00", large: true, lazy: true });
            merged_members.push([{ user_id: ME, roles: my, nick: null, avatar: null, joined_at: "2020-01-01T00:00:00.000000+00:00", flags: 0, mute: false, deaf: false }]);
        }
        return JSON.stringify({ t: "READY", s: 1, op: 0, d: { v: 9, user: { ...user(0), premium_type: 0, flags: 0, email: null, phone: null }, users, guilds, merged_members, relationships: [], private_channels: [], session_id: "made-up", session_type: "normal",
            read_state: { version: 1, partial: false, entries }, user_guild_settings: { version: 1, partial: false, entries: guilds.map(g => ({ guild_id: g.id, muted: false, channel_overrides: [], flags: 0, version: 1 })) }, resume_gateway_url: "wss://example.invalid", api_code_version: 1, country_code: "XX" } });
    };

    // What Discord could send one small account, one event after the other: [[type, d], ...]. Owner, administrator, overwrites
    // for you, none at all, odd numbers, threads, categories, spoiler and obfuscated channels, the server that comes before
    // READY, and channels that change later. By number: the same one gives the same account.
    globalThis.oddAccount = seed => {
        const rnd = dice(seed * 7919 + 17), chance = p => rnd() < p, pick = list => list[rnd() * list.length | 0];
        let n = seed * 1000;
        const id = () => String(300000000000000000n + BigInt(++n) * 4194304n);
        const number = () => chance(0.75) ? pick(SETS) : chance(0.5) ? pick(["1024", "8", "1032", "0", "3072"])
            : pick([undefined, null, 1024, 8, 0, 1024.5, -1, -1024, true, "", " 1024 ", "0x400", "0x8", "1e3", "1024.0", "-1024", "+1024", "abc", "1_024", "٣", "01024", "2147483648", "9007199254741016",
                "340282366920938463463374607431768212480", "1".repeat(200) + "024", "9".repeat(40), {}, [], ["1024"], [1, 2]]);
        const other = id(), rooms = [];
        const overwrite = (gid, roles) => {
            const o = pick([{ id: gid, type: 0 }, { id: pick(roles).id, type: 0 }, { id: pick(roles).id, type: 0 }, { id: ME, type: 1 }, { id: other, type: 1 }, { id: ME, type: 0 }, { id: gid, type: pick([1, "0", undefined, null]) }, { id: pick(roles).id, type: pick([1, "0", null]) }, { id: id(), type: 0 }, { type: 0 }, { id: ME, type: "1" }]);
            const a = number(), d = number();
            return { ...o, ...(a !== undefined && { allow: a }), ...(d !== undefined && { deny: d }) };
        };
        const channel = (gid, roles, parent) => {
            const type = pick([0, 0, 0, 2, 4, 5, 10, 11, 12, 13, 15, 16, 99]), c = { id: id(), type, name: `room-${n}`, position: n % 50, parent_id: parent };
            const kind = rnd();
            if (kind > 0.95) c.permission_overwrites = null;
            else if (kind > 0.1) c.permission_overwrites = Array.from({ length: rnd() * 6 | 0 }, () => overwrite(gid, roles));
            if (chance(0.5)) c.permission_overwrites = [{ id: gid, type: 0, allow: "0", deny: "1024" }, ...(c.permission_overwrites ?? [])];
            if (chance(0.7)) c.flags = pick([0, 1 << 17, 1 << 21, 1 << 17 | 1 << 21, 1 << 4, "131072", null]);
            if (chance(0.1)) c.name = pick(["", null, undefined, "\u{1F512} already", "caf\u00e9 \u{1F980}", 5, "tab\there \"quoted\" \ud83d"]);
            if (chance(0.3)) c.topic = pick([null, "a topic", "\u4f60\u597d"]);
            if (chance(0.2)) c.available_tags = [{ id: id(), name: "tag", emoji_id: null, moderated: false }];
            if (chance(0.2)) c.icon_emoji = { id: null, name: "\u{1F980}" };
            if (chance(0.1)) c.guild_id = gid;
            if (chance(0.03)) delete c.id;
            else rooms.push([gid, c]);
            return c;
        };
        const guild = () => {
            const gid = id(), roles = [{ id: gid, name: "@everyone", permissions: chance(0.6) ? "1071698660929" : number() }, ...Array.from({ length: 1 + rnd() * 6 | 0 }, (_, k) => ({ id: id(), name: `Role ${k}`, permissions: chance(0.6) ? "0" : number() }))];
            if (chance(0.05)) roles.push({ ...roles[1], permissions: "8" });   // (the same role twice: the later one counts)
            const top = chance(0.5) ? null : id(), owner = chance(0.1) ? ME : other;
            const channels = Array.from({ length: rnd() * 12 | 0 }, () => channel(gid, roles, top));
            const g = { id: gid, channels, roles, voice_states: channels.filter(c => c.id && chance(0.3)).map(c => ({ user_id: other, channel_id: c.id })) };
            if (chance(0.5)) Object.assign(g, { name: "a server", owner_id: owner }); else g.properties = { id: gid, name: "a server", owner_id: owner, ...(chance(0.2) && { roles }) };
            if (g.properties?.roles) delete g.roles;
            if (chance(0.1)) delete g.voice_states;
            const mine = roles.slice(1).filter(() => chance(0.4)).map(r => r.id);
            if (chance(0.1)) mine.push(id());
            return { g, mine, me: chance(0.5) ? { user_id: ME, roles: mine } : { user: { id: ME, username: "alice" }, roles: mine } };
        };
        const events = [], servers = Array.from({ length: 1 + rnd() * 4 | 0 }, guild);
        const user = { id: ME, username: "alice", premium_type: 0 };
        if (chance(0.5)) {   // the server that is open comes first, and READY leaves its channels out
            const { g, mine } = servers[0];
            events.push(["INITIAL_GUILD", { ...g, members: chance(0.8) ? [{ user: { id: other }, roles: [] }, { user, roles: mine }] : [] }]);
            servers[0].g = { ...g }; if (chance(0.8)) delete servers[0].g.channels;
        }
        const ready = () => ["READY", { v: 9, user, session_id: "made-up", guilds: servers.map(s => s.g), merged_members: servers.map(s => chance(0.95) ? [s.me] : []), private_channels: [], relationships: [], users: [] }];
        events.push(ready());
        for (let k = 0; k < 8 && rooms.length; k++) {
            const [gid, c] = pick(rooms), what = rnd();
            const s = servers.find(x => x.g.id === gid), roles = s?.g.roles ?? s?.g.properties?.roles ?? [{ id: gid }];
            if (what < 0.6) events.push([chance(0.8) ? "CHANNEL_UPDATE" : "CHANNEL_CREATE", { ...c, guild_id: gid, permission_overwrites: chance(0.2) ? [] : Array.from({ length: 1 + rnd() * 4 | 0 }, () => overwrite(gid, roles)) }]);
            else if (what < 0.7) events.push(["CHANNEL_DELETE", { id: c.id, guild_id: gid }]);
            else if (what < 0.9) { const x = guild(); events.push(["GUILD_CREATE", { ...x.g, members: chance(0.9) ? [{ user, roles: x.mine }] : undefined }]); }
            else events.push(ready());
        }
        return events;
    };
})();
