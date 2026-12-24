// Run in QuickJS by test/stores_memory_test.cpp (print, used and ms are its functions): days of events of an account in
// 100 servers, made up in the shape Discord sends them, and what the stores hold afterwards.
import * as S from "cinder/stores";
const C = globalThis.__cinder, { print, used, ms } = globalThis;
const id = n => String(100000000000000000n + BigInt(n) * 4194304n);
const uid = n => id(n), gid = n => id(90000000 + n), cid = n => id(80000000 + n);
const user = n => ({ id: uid(n), username: `user_${n}`, global_name: `User ${n}`, discriminator: "0", avatar: `a${String(n).padStart(31, "0")}`, public_flags: 0, avatar_decoration_data: null, clan: null, primary_guild: null, display_name_styles: null, collectibles: null });
const memberData = () => ({ nick: null, avatar: null, banner: null, roles: [gid(1), gid(2), gid(3)], joined_at: "2023-01-01T00:00:00.000000+00:00", premium_since: null, communication_disabled_until: null, deaf: false, mute: false, pending: false, flags: 0 });
const presence = n => ({ status: "online", client_status: { desktop: "online" }, activities: [{ type: 0, name: "A game", id: "ec0b28a579ecb4bd", created_at: 1700000000000, timestamps: { start: 1700000000000 }, details: "In a match", state: "Ranked" }], user: { id: uid(n) }, guild_id: gid(0) });
let mid = 100_000_000;
const message = (guild, channel, n) => ({ id: id(mid++), channel_id: cid(channel), guild_id: gid(guild), type: 0, content: `This is message number ${mid} and it has a common length for a chat.`, author: user(n), member: memberData(), timestamp: "2024-01-01T00:00:00.000000+00:00", edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], pinned: false, flags: 0, nonce: String(mid) });
const channel = (guild, n) => ({ id: cid(n), guild_id: gid(guild), type: 0, name: `channel-${n}`, position: n, parent_id: cid(1), permission_overwrites: [{ id: gid(guild), type: 0, allow: "0", deny: "1024" }], topic: null, last_message_id: id(5), rate_limit_per_user: 0, nsfw: false, flags: 0 });
const feed = (type, d) => C.storeFeed(type, JSON.parse(JSON.stringify(d)));   // (as from the gateway: objects of its own)
const MB = bytes => (bytes / 1e6).toFixed(1) + " MB";
const ok = (what, pass, extra = "") => print(`${pass ? "ok  " : "FAIL"} ${what}${extra && ` (${extra})`}`);

const start = used();
feed("READY", { user: { id: uid(1), username: "alice" }, session_id: "s", guilds: Array.from({ length: 100 }, (_, g) => ({ id: gid(g), name: `server ${g}`, roles: [], channels: Array.from({ length: 50 }, (_, c) => channel(g, g * 50 + c)) })) });
C.paneChannel(cid(0));
const first = used();
print(`empty ${MB(start)}, 100 servers with 5000 channels ${MB(first - start)}`);

let longest = 0;
const tick = () => { globalThis.clock += 1000; const t = ms(); C.tick(); longest = Math.max(longest, ms() - t); };
const PEOPLE = 60_000, days = globalThis.LONGER ? 3 : 1;
const t = ms();
let peak = 0;
for (let day = 0; day < days; day++) {
    for (let n = 0; n < PEOPLE; n++) {
        const who = 100 + day * PEOPLE + n, guild = n % 100;
        feed("GUILD_MEMBER_LIST_UPDATE", { guild_id: gid(guild), ops: [{ op: "INSERT", item: { member: { ...memberData(), user: user(who), presence: presence(who) } } }] });
        if (n % 2) feed("MESSAGE_CREATE", message(guild, n % 250, who));
        if (n % 200 === 199) tick();   // (a second; more than comes by anywhere)
        if (n % 10_000 === 9999) {
            const now = used();
            peak = Math.max(peak, now);
            print(`  ${(day * PEOPLE + n + 1)} people and ${(day * PEOPLE + n + 1) / 2} messages gone by: ${MB(now)}`);
        }
    }
}
for (let i = 0; i < 40; i++) tick();
print(`${((ms() - t) / days / PEOPLE * 1000).toFixed(0)} us per person, longest pass of the timers ${longest.toFixed(0)} ms`);
print(C.storeSizes());
const last = PEOPLE * days + 99;
ok("the stores stay below 150 MB, of the 256 there are", peak < 150e6, MB(peak));
ok("the last ones are there", S.UserStore.getUser(uid(last))?.username === `user_${last}` && !!S.GuildMemberStore.getMember(gid(99), uid(last)) && S.PresenceStore.getStatus(uid(last)) === "online");
const channels = used();
for (let g = 1; g < 100; g++) feed("GUILD_DELETE", { id: gid(g) });
ok("servers you left leave nothing behind", used() - start < channels - start - 0.8 * (first - start), `${MB(channels)}, then ${MB(used())}`);
