// Node test: a custom emoji looked up by its id in 100 servers with 250 emoji each. FakeNitro asks for
// one per emoji link, in every new message and in the history of a channel, while Discord waits, and most
// are from servers you aren't in. So a lookup must not go through the servers' emoji.
// Run: node runtime/test/emojistore_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map([["FakeNitro.transformCompoundSentence", "true"]]);
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`) });
const [{ EmojiStore, GuildStore }] = await bundle(["cinder/stores", "plugins/fakeNitro/index.ts"]);
C.sync();
const gateway = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));

const GUILDS = 100, EACH = 250;
const emoji = (g, e) => ({ id: String(1e6 + g * 1000 + e), name: `e${g}_${e}`, animated: e % 2 === 1 });
const guilds = Array.from({ length: GUILDS }, (_, g) => ({ id: String(5000 + g), roles: [], channels: [], emojis: Array.from({ length: EACH }, (_, e) => emoji(g, e)) }));
gateway("READY", { user: { id: "1", username: "me" }, guilds });

// Every read of an emoji's id, counted.
let reads = 0;
for (const g of Object.values(GuildStore.getGuilds())) for (const e of g.emojis) {
    const { id } = e;
    Object.defineProperty(e, "id", { enumerable: true, configurable: true, get() { reads++; return id; } });
}
const counted = fn => { reads = 0; const r = fn(); return [r, reads]; };
const last = emoji(99, 249).id;
const [found, n] = counted(() => EmojiStore.getCustomEmojiById(last));
check("the last server's last emoji", found, { ...emoji(99, 249), guildId: "5099", require_colons: true });
ok(`found with ${n} emoji looked at`, n <= 2);
const [none, m] = counted(() => EmojiStore.getCustomEmojiById("404"));
check("one of a server you aren't in", none, undefined);
ok(`not found with ${m} emoji looked at`, m <= 2);

// A page of 50 messages with five emoji links each, as FakeNitro gets it before Discord does.
const link = (id, name) => `https://cdn.discordapp.com/emojis/${id}.webp?size=48&name=${name}`;
const page = Array.from({ length: 50 }, (_, i) => ({ id: String(i), channel_id: "7", author: { id: "2", username: "you" },
    content: Array.from({ length: 5 }, (_, k) => link(k ? String(9e6 + i * 10 + k) : last, `n${k}`)).join(" ") }));
const [out, k] = counted(() => C.http("res:GET /channels/:id/messages", "/channels/7/messages", "200", JSON.stringify(page)));
check("the links are shown as emoji", JSON.parse(out)[0].content, `<:e99_249:${last}> <:n1:9000001> <:n2:9000002> <:n3:9000003> <:n4:9000004>`);
ok(`250 links, ${k} emoji looked at`, k <= 500);

// The lists change.
const has = id => EmojiStore.getCustomEmojiById(id)?.guildId;
gateway("GUILD_EMOJIS_UPDATE", { guild_id: "5000", emojis: [{ ...emoji(0, 1), name: "renamed" }, { id: "77", name: "new" }] });
check("a server's new list", [EmojiStore.getCustomEmojiById(emoji(0, 1).id)?.name, has("77"), has(emoji(0, 0).id), C.emojiById("77")?.name], ["renamed", "5000", undefined, "new"]);
gateway("GUILD_UPDATE", { id: "5001", name: "n" });
check("a server update without emoji keeps them", has(emoji(1, 5).id), "5001");
gateway("GUILD_UPDATE", { id: "5003", properties: { emojis: [{ id: "76", name: "p" }] } });
check("a list in the server's properties", [has("76"), has(emoji(3, 5).id), has(emoji(4, 5).id)], ["5003", undefined, "5004"]);
gateway("GUILD_UPDATE", { id: "5003", emojis: [] });
check("an empty list", has("76"), undefined);
gateway("GUILD_CREATE", { id: "5001", emojis: [{ id: "78", name: "only" }], channels: [] });
check("a server sent again", [has("78"), has(emoji(1, 5).id)], ["5001", undefined]);
gateway("GUILD_DELETE", { id: "5002", unavailable: true });
check("an outage changes nothing", has(emoji(2, 5).id), "5002");
gateway("GUILD_DELETE", { id: "5002" });
check("a server left", [has(emoji(2, 5).id), has(emoji(4, 5).id)], [undefined, "5004"]);
gateway("READY", { user: { id: "9", username: "other" }, guilds: [{ id: "6000", emojis: [{ id: "79", name: "x" }], channels: [] }] });
check("another account", [has("79"), has(emoji(4, 5).id)], ["6000", undefined]);
done();
