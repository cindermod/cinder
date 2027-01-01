// Node test: FakeNitro through the real cinder.js and stores (READY in, then the plugin's HTTP and
// gateway hooks), with Cinder's url.js as URL. The expected results are what Vencord's FakeNitro
// gives for the same message. Run: node test/fakenitro_test.mjs (needs tools/npm install).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const [{ default: FakeNitro }, { UserStore }] = await bundle(["plugins/fakeNitro/index.ts", "@webpack/common"]);
C.sync();

const set = (key, value) => { FakeNitro.settings.store[key] = value; };
const gateway = (type, d) => {   // plugins first (as Phoenix gets it), then the stores
    const r = C.intercept(type, JSON.stringify({ op: 0, t: type, d }));
    const text = r && r !== "DROP" ? r : JSON.stringify({ op: 0, t: type, d });
    C.flux(type, text);
    return JSON.parse(text).d;
};
const send = (channelId, content, sticker_ids = []) => {
    const r = C.http("req:POST /channels/:id/messages", `/channels/${channelId}/messages`, 0, JSON.stringify({ content, sticker_ids }));
    return r ? JSON.parse(r) : { content, sticker_ids };
};
const edit = (channelId, content) => {
    const r = C.http("req:PATCH /channels/:id/messages/:id", `/channels/${channelId}/messages/5`, 0, JSON.stringify({ content }));
    return (r ? JSON.parse(r) : { content }).content;
};
const receive = m => {
    const d = gateway("MESSAGE_CREATE", { id: "77", channel_id: "c1", author: { id: "8" }, embeds: [], attachments: [], ...m });
    return { content: d.content, sticker_items: d.sticker_items ?? [], embeds: d.embeds.length, attachments: d.attachments.length };
};

// ---- the world --------------------------------------------------------------------------------
// Me ("1") in g1 (channels c1, and c1x where @everyone can't use external emojis or stickers) and
// g2. g1 has a subscription role I don't have; g2 a Twitch role I do have.
const EXT = String((1n << 18n) | (1n << 37n));
const ready = premium => gateway("READY", {
    user: { id: "1", username: "me", premium_type: premium },
    guilds: [
        {
            id: "g1", owner_id: "9",
            roles: [{ id: "g1", permissions: String((1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 18n) | (1n << 37n)) },
                { id: "rsub", permissions: "0", tags: { subscription_listing_id: "5", available_for_purchase: null } }],
            channels: [{ id: "c1", type: 0 }, { id: "c1x", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: EXT }] }],
            emojis: [{ id: "101", name: "cat" }, { id: "102", name: "dance", animated: true }, { id: "106", name: "subemo", roles: ["rsub"] }],
            stickers: [{ id: "201", name: "Cool Cat", format_type: 1 }],
        },
        {
            id: "g2", owner_id: "9",
            roles: [{ id: "g2", permissions: String(1n << 10n) }, { id: "rtw", permissions: "0", tags: { integration_id: "3" } }],
            channels: [{ id: "c2", type: 0 }],
            emojis: [{ id: "103", name: "dog" }, { id: "104", name: "party", animated: true }, { id: "107", name: "twitchy", animated: true, managed: true, roles: ["rtw"] }, { id: "105", name: "gone", available: false }],
            stickers: [{ id: "202", name: "dog's day! (ok)", format_type: 1 }, { id: "203", name: "spin", format_type: 4 }],
        },
    ],
    merged_members: [[{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["rtw"] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
});
const ready0 = ready(0);
check("READY: Phoenix is told Nitro", ready0.user.premium_type, 2);

// ---- sending, no Nitro --------------------------------------------------------------------------
const cdn = (id, q) => `https://cdn.discordapp.com/emojis/${id}.webp?size=48${q}&lossless=true`;
check("own server's static emoji stays", send("c1", "hi <:cat:101>").content, "hi <:cat:101>");
check("own server's animated emoji: webp link with animated=true",
    send("c1", "<a:dance:102> yay").content, `[dance](${cdn("102", "&animated=true&name=dance")}) yay`);
check("other server's emoji: link, a space kept on each side",
    send("c1", "a<:dog:103>b").content, `a [dog](${cdn("103", "&name=dog")}) b`);
check("two emojis next to each other: one space between",
    send("c1", "<:dog:103><:dog:103>").content, `[dog](${cdn("103", "&name=dog")}) [dog](${cdn("103", "&name=dog")})`);
check("an emoji Discord doesn't know stays", send("c1", "<:what:999>").content, "<:what:999>");
check("send: written differently than Discord writes it (no a: on an animated one) stays", send("c1", "<:party:104>").content, "<:party:104>");
check("subscription emoji without the role: link", send("c1", "<:subemo:106>").content, `[subemo](${cdn("106", "&name=subemo")})`);
check("Twitch emoji with the role, external emojis allowed: stays", send("c1", "<a:twitchy:107>").content, "<a:twitchy:107>");
check("Twitch emoji with the role, external emojis not allowed: link",
    send("c1x", "<a:twitchy:107>").content, `[twitchy](${cdn("107", "&animated=true&name=twitchy")})`);
check("in a DM, external emojis are allowed (Twitch role)", send("dm", "<a:twitchy:107>").content, "<a:twitchy:107>");

set("useHyperLinks", false);
check("useHyperLinks off: the bare link", send("c1", "<:dog:103>").content, cdn("103", "&name=dog"));
set("useHyperLinks", true);
set("hyperLinkText", "[{{NAME}}]");
check("hyperLinkText", send("c1", "<:dog:103>").content, `[[dog]](${cdn("103", "&name=dog")})`);
set("hyperLinkText", "{{NAME}}");
set("emojiSize", 128);
check("emojiSize", send("c1", "<:dog:103>").content, `[dog](https://cdn.discordapp.com/emojis/103.webp?size=128&name=dog&lossless=true)`);
set("emojiSize", 48);

check("other server's sticker: link with the name form-encoded, sticker removed",
    send("c1", "look", ["202"]), { content: "look [dog's day! (ok)](https://media.discordapp.net/stickers/202.png?size=160&name=dog%27s+day%21+%28ok%29&lossless=true)", sticker_ids: [] });
check("GIF sticker: .gif link", send("c1", "", ["203"]), { content: "[spin](https://media.discordapp.net/stickers/203.gif?size=160&name=spin&lossless=true)", sticker_ids: [] });

// A server with all its members can be megabytes: Discord must not wait until its stickers are read.
// (Text that is no JSON would be reported if anybody parsed it here.)
check("servers and their stickers aren't read before Discord gets them",
    ["GUILD_CREATE", "INITIAL_GUILD", "GUILD_STICKERS_UPDATE"].map(t => C.intercept(t, "{")), ["", "", ""]);
const linked = id => send("c1", "", [id]).content.match(/^\[(.*?)\]/)?.[1];
gateway("GUILD_CREATE", { id: "g8", stickers: [{ id: "801", name: "eight", format_type: 1 }], channels: [] });
gateway("INITIAL_GUILD", { id: "g9", stickers: [{ id: "901", name: "nine", format_type: 1 }, { id: "902", name: "gone", format_type: 1 }], channels: [] });
check("but they are known afterwards", ["801", "901", "902"].map(linked), ["eight", "nine", "gone"]);
gateway("GUILD_STICKERS_UPDATE", { guild_id: "g9", stickers: [{ id: "901", name: "new name", format_type: 1 }] });
check("also after a server's list changes", ["801", "901", "902"].map(linked), ["eight", "new name", undefined]);
gateway("GUILD_UPDATE", { id: "g9", properties: { stickers: [{ id: "903", name: "in properties", format_type: 1 }] } });
check("or comes in its properties", ["901", "903"].map(linked), [undefined, "in properties"]);
gateway("GUILD_DELETE", { id: "g9", unavailable: true });
gateway("GUILD_DELETE", { id: "g8" });
check("a server you left: its stickers go, not those of one that is only unavailable", ["801", "903"].map(linked), [undefined, "in properties"]);

check("own server's sticker stays", send("c1", "", ["201"]), { content: "", sticker_ids: ["201"] });
check("Discord's own sticker stays", send("c1", "", ["301"]), { content: "", sticker_ids: ["301"] });

// ---- sending with Nitro -----------------------------------------------------------------------
gateway("USER_UPDATE", { id: "1", premium_type: 2 });
check("Nitro: other server's emoji stays", send("c1", "<a:party:104>").content, "<a:party:104>");
check("Nitro: external emojis not allowed in the channel: link", send("c1x", "<a:party:104>").content, `[party](${cdn("104", "&animated=true&name=party")})`);
check("Nitro: unavailable emoji: link", send("c1", "<:gone:105>").content, `[gone](${cdn("105", "&name=gone")})`);
check("Nitro: subscription emoji without the role: link", send("c1", "<:subemo:106>").content, `[subemo](${cdn("106", "&name=subemo")})`);
check("Nitro: other server's sticker stays", send("c1", "", ["202"]).sticker_ids, ["202"]);
check("Nitro: external stickers not allowed: link", send("c1x", "", ["202"]).sticker_ids, []);
gateway("USER_UPDATE", { id: "1", premium_type: 1 });
check("Nitro Classic: emojis yes", send("c1", "<:dog:103>").content, "<:dog:103>");
check("Nitro Classic: stickers no", send("c1", "", ["202"]).sticker_ids, []);
gateway("USER_UPDATE", { id: "1", premium_type: 0 });

// ---- editing ----------------------------------------------------------------------------------
check("edit: every <:name:id> by id, whatever name it is written with",
    edit("c1", "<:x:103> <:cat:101>"), `[dog](${cdn("103", "&name=dog")}) <:cat:101>`);
check("edit: an escaped emoji stays", edit("c1", "\\<:dog:103>"), "\\<:dog:103>");

// ---- receiving --------------------------------------------------------------------------------
const party = cdn("104", "&animated=true&name=party");
check("a fake animated emoji (webp, animated=true) shows as the emoji, its embed hidden",
    receive({ content: party, embeds: [{ type: "image", url: party }] }), { content: "<a:party:104>", sticker_items: [], embeds: 0, attachments: 0 });
check("hyperlinked", receive({ content: `[party](${party})` }).content, "<a:party:104>");
check("a sticker linked with brackets in the text", receive({ content: "[a [new] one](https://media.discordapp.net/stickers/888.png?name=Hi)" }).sticker_items.length, 1);
{   // Long messages that are almost links: as fast as any other.
    const long = ["[".repeat(660) + "x" + "](http://x".repeat(330), "](http://x".repeat(400), "[a](http://x".repeat(330), "[".repeat(4000), "[a]".repeat(1300), "<http://x".repeat(440), "[" + "[a]".repeat(1300) + "http://x.y/"];
    const embeds = [{ type: "image", url: cdn("104") }], t = performance.now();
    for (const content of long) for (const text of [content, `see ${content}`]) receive({ content: text, embeds: structuredClone(embeds) });
    check("messages that are almost links take no time", performance.now() - t < 400, true);
}
check("a .gif link is animated", receive({ content: "https://cdn.discordapp.com/emojis/555.gif?size=48&name=blob" }).content, "<a:blob:555>");
check("the name from your servers comes first", receive({ content: "https://cdn.discordapp.com/emojis/103.webp?name=other" }).content, "<:dog:103>");
check("no name: FakeNitroEmoji", receive({ content: "https://cdn.discordapp.com/emojis/555.png" }).content, "<:FakeNitroEmoji:555>");
check("text and a link: left alone (transformCompoundSentence off)",
    receive({ content: `hi ${party}`, embeds: [{ type: "image", url: party }] }), { content: `hi ${party}`, sticker_items: [], embeds: 1, attachments: 0 });
check("two links: left alone", receive({ content: `${party} ${party}` }).content, `${party} ${party}`);
set("transformCompoundSentence", true);
check("transformCompoundSentence: each link, line breaks kept",
    receive({ content: `hi\n${party}  [x](${party})`, embeds: [{ type: "image", url: party }] }), { content: "hi\n<a:party:104>  <a:party:104>", sticker_items: [], embeds: 0, attachments: 0 });
check("hyperlinked, with brackets in the text", [receive({ content: `hi [[party]](${party}) [x](${party})` }).content, receive({ content: `[[two] [words]](${party})` }).content, receive({ content: `[a [party](${party})` }).content],
    ["hi <a:party:104> <a:party:104>", "<a:party:104>", "[a <a:party:104>"]);
set("transformCompoundSentence", false);
const sticker = "https://media.discordapp.net/stickers/202.png?size=160&name=dog%27s+day%21+%28ok%29&lossless=true";
check("a fake sticker link shows as the sticker",
    receive({ content: sticker, embeds: [{ type: "image", url: sticker }] }), { content: "", sticker_items: [{ id: "202", name: "dog's day! (ok)", format_type: 1 }], embeds: 0, attachments: 0 });
check("a hyperlinked sticker from a server you're not in: FakeNitroSticker (as Vencord)",
    receive({ content: "[two words](https://media.discordapp.net/stickers/888.png?name=Hi)" }), { content: "", sticker_items: [{ id: "888", name: "FakeNitroSticker", format_type: 1 }], embeds: 0, attachments: 0 });
check("a GIF attachment of a server sticker shows as the sticker",
    receive({ content: "", attachments: [{ id: "a", content_type: "image/gif", url: "https://cdn.discordapp.com/attachments/1/2/203.gif" }] }),
    { content: "", sticker_items: [{ id: "203", name: "spin", format_type: 2 }], embeds: 0, attachments: 0 });
set("transformEmojis", false);
check("transformEmojis off", receive({ content: party }).content, party);
set("transformEmojis", true);
const history = JSON.parse(C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify([{ id: "1", content: party, embeds: [], attachments: [] }])));
check("message history is transformed too", history[0].content, "<a:party:104>");

// ---- another account ----------------------------------------------------------------------------
// The stickers are the new account's, and so is the tier that the stores keep.
const account = (id, premium_type, stickers) => gateway("READY", { user: { id, username: "me", premium_type }, private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
    guilds: [{ id: "g5", owner_id: "9", roles: [{ id: "g5", permissions: String(1n << 10n) }], channels: [{ id: "c5", type: 0 }], stickers }] });
account("2", 0, [{ id: "501", name: "five", format_type: 1 }]);
check("another account: its stickers, and none of the one before", ["202", "501", "903"].map(linked), [undefined, "five", undefined]);
gateway("GUILD_STICKERS_UPDATE", { guild_id: "g5", stickers: [{ id: "502", name: "later", format_type: 1 }] });
check("its server's list changes", ["501", "502"].map(linked), [undefined, "later"]);
check("no Nitro: the stores know the real tier", UserStore.getCurrentUser().premium_type, 0);
account("3", 2, [{ id: "502", name: "later", format_type: 1 }]);
check("an account with Nitro: the same sticker stays one", [send("dm", "", ["502"]).sticker_ids, UserStore.getCurrentUser().premium_type], [["502"], 2]);
gateway("USER_UPDATE", { id: "3", premium_type: 0 });
check("its Nitro ends: a link", [linked("502"), UserStore.getCurrentUser().premium_type], ["later", 0]);

done();
