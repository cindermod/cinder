// Node test: MessageLinkEmbeds through the real cinder.js and stores. A message that links another
// gets a card under it (where, author, time, text with mentions by name, images); messages not in
// the store are fetched once over REST (the history around them); links to channels you can't see,
// listed ids and more than 5 links are left out as in Vencord.
// Run: node runtime/test/messagelinkembeds_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const requests = [];
let answer = () => [200, "[]"];
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        requests.push(`${method} ${url}`);
        const [status, body] = answer(url);
        setImmediate(() => globalThis.__cinderRestDone(id, status, body, status < 300 ? "" : `HTTP ${status}`));
        return true;
    },
});
const [{ default: Plugin, messageCache, plainText, requiresRichEmbed, useAutomod, fileLines, reactionRows }, { MessageStore }] = await bundle(["plugins/messageLinkEmbeds/index.tsx", "@webpack/common"]);
const { describe } = await bundle("js/cinder/ui.js");
C.sync();

// Time goes on: a second at a time, or ms at once.
const wait = async ms => { now += ms; C.tick(); for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const settle = async () => { for (let i = 0; i < 3; i++) await wait(1000); };

// Ids long enough for Discord's link pattern (17-20 digits).
const G = "100000000000000001", GEN = "100000000000000010", SECRET = "100000000000000011", DM = "100000000000000012";
const ME = "200000000000000001", ALICE = "200000000000000002", BOB = "200000000000000003";
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id, username: "me" },
    users: [{ id: ALICE, username: "alice", global_name: "Alice", avatar: "a1" }, { id: BOB, username: "bob" }],
    guilds: [{ id: G, name: "Forge", icon: "gi", owner_id: BOB, roles: [{ id: G, permissions: P([10, 11]) }, { id: "300000000000000001", name: "mods", permissions: "0" }],
        channels: [{ id: GEN, type: 0, name: "general" }, { id: SECRET, type: 0, name: "secret", permission_overwrites: [{ id: G, type: 0, allow: "0", deny: P([10]) }] }] }],
    merged_members: [[{ user_id: id, roles: [] }]],
    private_channels: [{ id: DM, type: 1, recipient_ids: [ALICE] }],
} }));
ready(ME);
C.setSelected(GEN);
const msg = (id, channel_id, content, extra = {}) => ({ id, channel_id, guild_id: channel_id === DM ? undefined : G, author: { id: ALICE, username: "alice", global_name: "Alice", avatar: "a1" },
    content, timestamp: "2026-12-01T10:00:00.000Z", attachments: [], embeds: [], ...extra });
const gw = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const link = (c, m, g = G) => `https://discord.com/channels/${g}/${c}/${m}`;

// Expand the accessory's element tree (components called, as Cinder's ui.js does) into its text and images.
function expand(el, out = { text: [], img: [] }) {
    if (el == null || el === false || el === true) return out;
    if (Array.isArray(el)) { for (const e of el) expand(e, out); return out; }
    if (typeof el === "string" || typeof el === "number") { out.text.push(String(el)); return out; }
    if (typeof el.type === "function") return expand(el.type(el.props ?? {}), out);
    if (el.type === "img") out.img.push(el.props.src);
    return expand(el.props?.children, out);
}
const view = m => {
    const el = Plugin.renderMessageAccessory({ message: m });
    return el ? expand(el) : null;
};

// A linked message that is in the store already.
gw("MESSAGE_CREATE", msg("400000000000000001", GEN, `hello <@${BOB}> in <#${GEN}> <:blob:123456> <@&300000000000000001>`));
const linking = msg("400000000000000002", GEN, `look ${link(GEN, "400000000000000001")}`, { author: { id: BOB, username: "bob" } });
let v = view(linking);
check("in the store: no request", requests, []);
check("card: where it is", v.text.includes("Server - Forge › #general"), true);
check("card: author and time", [v.text.includes("Alice"), v.text.some(t => /^12\/1\/26, \d+:[03]0 [AP]M$/.test(t))], [true, true]);
const styleOf = (el, words) => {
    if (el == null || typeof el !== "object") return undefined;
    if (Array.isArray(el)) { for (const e of el) { const st = styleOf(e, words); if (st) return st; } return undefined; }
    if (typeof el.type === "function") return styleOf(el.type(el.props ?? {}), words);
    return [el.props?.children].flat().join("") === words ? el.props.style : styleOf(el.props?.children, words);
};
gw("GUILD_ROLE_CREATE", { guild_id: G, role: { id: "300000000000000002", name: "red", position: 2, color: 0xff0000, permissions: "0" } });
gw("GUILD_MEMBER_UPDATE", { guild_id: G, user: { id: ALICE, username: "alice", global_name: "Alice", avatar: "a1" }, nick: "Al", roles: ["300000000000000002"] });
const named = Plugin.renderMessageAccessory({ message: linking });
check("card: the nickname in the role's colour", [view(linking).text.includes("Al"), styleOf(named, "Al")?.color], [true, "#ff0000"]);
gw("GUILD_MEMBER_UPDATE", { guild_id: G, user: { id: ALICE, username: "alice", global_name: "Alice", avatar: "a1" }, nick: null, roles: [] });
check("card: text with mentions, channel, emoji and role by name", v.text.includes("hello @bob in #general :blob: @mods"), true);
check("card: server icon and author avatar", v.img, ["https://cdn.discordapp.com/icons/100000000000000001/gi.png?size=32", "https://cdn.discordapp.com/avatars/200000000000000002/a1.png?size=32"]);

// Not in the store: fetched around the id, once, then drawn.
answer = url => [200, JSON.stringify([msg("400000000000000003", GEN, "", { attachments: [
    { id: "1", url: "https://cdn.discordapp.com/attachments/1/2/cat.png", proxy_url: "https://media.discordapp.net/attachments/1/2/cat.png", content_type: "image/png", width: 800, height: 400 },
    { id: "2", url: "https://cdn.discordapp.com/attachments/1/3/notes.txt", content_type: "text/plain" },
] })])];
const fetching = msg("400000000000000004", GEN, link(GEN, "400000000000000003"));
check("not in the store: nothing yet", view(fetching), null);
view(fetching);
await settle();
check("fetched once, around the message", requests, ["GET /channels/100000000000000010/messages?around=400000000000000003&limit=1"]);
v = view(fetching);
check("fetched: image fitted into 400 x 300", v?.img.slice(2), ["https://media.discordapp.net/attachments/1/2/cat.png"]);
check("no text, a file besides the image: the file is listed once, no [no content] line repeating it",
    [v?.text.some?.(t => t.includes("[no content")) ?? String(v?.text).includes("[no content"), v?.text.filter?.(t => t.includes("notes.txt")).length], [false, 1]);
const fitted = (() => { const el = Plugin.renderMessageAccessory({ message: fetching }); let found; (function walk(e) { if (!e || typeof e !== "object") return; if (Array.isArray(e)) return e.forEach(walk); if (typeof e.type === "function") return walk(e.type(e.props)); if (e.type === "img" && e.props.src.includes("cat.png")) found = [e.props.width, e.props.height]; walk(e.props?.children); })(el); return found; })();
check("fitted size", fitted, [400, 200]);
check("the file that isn't an image: a line with its name", v?.text.some(t => t.includes("notes.txt")), true);
check("file line with its size", fileLines({ attachments: [{ filename: "a.zip", size: 1536, content_type: "application/zip" }, { filename: "b.png", content_type: "image/png" }] }), ["\u{1F4CE} a.zip (1.5 KB)"]);

// What has no text, image or file of its own still says what it is.
{
    let n = 0;
    const words = extra => {
        const id = `42000000000000${String(1000 + n++)}`, from = `43000000000000${String(1000 + n)}`;
        gw("MESSAGE_CREATE", msg(id, GEN, extra.content ?? "", extra));
        const v = view(msg(from, GEN, link(GEN, id)));
        return { all: v.text.join("|"), img: v.img.slice(2) };
    };
    const bot = words({ embeds: [{ type: "rich", title: "Build 12", description: "All green", fields: [{ name: "Time", value: "3 min" }], image: { url: "https://x.test/b.png", width: 10, height: 10 } }] });
    check("a bot's embed: its title, text, fields and image", [["Build 12", "All green", "Time: 3 min"].map(t => bot.all.includes(t)), bot.img], [[true, true, true], ["https://x.test/b.png"]]);
    const fwd = words({ message_snapshots: [{ message: { content: "passed on", attachments: [{ filename: "a.txt", content_type: "text/plain" }], embeds: [] } }] });
    check("a forwarded message: its text and files", ["Forwarded", "passed on", "a.txt"].map(t => fwd.all.includes(t)), [true, true, true]);
    check("a sticker: its name", words({ sticker_items: [{ id: "1", name: "Wave", format_type: 1 }] }).all.includes("Sticker: Wave"), true);
    check("a poll: its question", words({ poll: { question: { text: "Tea?" } } }).all.includes("Tea?"), true);
    check("a Tenor GIF: its picture", words({ content: "x", embeds: [{ type: "gifv", url: "https://tenor.com/view/x", thumbnail: { url: "https://x.test/t.png", width: 9, height: 9 } }] }).img, ["https://x.test/t.png"]);
    const secret = words({ content: "||https://x.test/plot||", embeds: [{ type: "article", url: "https://x.test/plot", title: "He did it", thumbnail: { url: "https://x.test/p.png" } }] });
    check("the preview of a hidden link stays hidden", [secret.all.includes("He did it"), secret.img], [false, []]);
    const masked = words({ embeds: [{
        type: "rich", title: "title ||answer||", description: "x".repeat(480) + " ||ending" + "y".repeat(100) + "|| ok",
        fields: [{ name: "Time", value: "3 min" }],
    }] });
    check("cover titles in the rich card", [masked.all.includes("title [spoiler]"), masked.all.includes("answer")], [true, false]);
    check("cover before cutting the embed", [masked.all.includes("ending"), masked.all.includes("[spoiler] ok")], [false, true]);
    const label = "w".repeat(498);
    const wide = words({ embeds: [{ type: "rich", description: label + "👍🏽!" }] });
    check("embed preview keeps skin tone with emoji", wide.all.includes(label + "…"), true);
    const hidden = words({ embeds: [{
        type: "rich", author: { name: "author ||ending||" },
        fields: [{ name: "||name||", value: "visible ||value||" }],
    }] });
    check("field and author spoilers", ["ending", "name", "value", "visible"].map(name => hidden.all.includes(name)), [false, false, false, true]);
    const pic = words({ content: "||a `||` https://EXAMPLE.com/a.png||", embeds: [
        { type: "rich", title: "Page", image: { url: "https://example.com/a.png", width: 10, height: 10 } }
    ] });
    check("a covered rich picture is not loaded", pic.img, []);
    const story = words({ content: "||a `||` https://EXAMPLE.com/plot||", embeds: [
        { type: "article", url: "https://example.com/plot", title: "ending", thumbnail: { url: "https://example.com/a.png" } }
    ] });
    check("cover the whole card of a hidden URL", [story.all.includes("ending"), story.img], [false, []]);
    check("only buttons: not an empty card", words({ components: [{ type: 1, components: [] }] }).all.includes("Open the message"), true);
}

// The reactions are a row at the end of the card: Discord's emoji as a picture, the others as text, each with its number.
{
    const words = reactions => {
        messageCache.set(`${GEN}:400000000000000077`, msg("400000000000000077", GEN, "liked", { reactions }));
        const el = view(msg("400000000000000078", GEN, link(GEN, "400000000000000077")));
        return [el.text.slice(el.text.indexOf("liked") + 1), el.img.filter(u => u.includes("/emojis/"))];
    };
    check("reactions: emoji and numbers", words([{ emoji: { id: null, name: "❤️" }, count: 2, me: false }, { emoji: { id: "123456", name: "blob" }, count: 1, me: true }]),
        [["❤️", "2", "1"], ["https://cdn.discordapp.com/emojis/123456.webp?size=32"]]);
    const twenty = Array.from({ length: 20 }, (_, i) => ({ emoji: { id: null, name: "❤️" }, count: i < 10 ? 1 : 1000 }));
    check("many reactions: in rows that fit into the card", reactionRows({ reactions: twenty }).map(r => r.length), [8, 6, 5, 1]);
    check("no reactions: no row", [words(undefined), words([]), words([{ emoji: { id: null, name: "❤️" }, count: 0 }])], [[[], []], [[], []], [[], []]]);
}

// Vencord's automod embeds setting, and what makes "prefer" fall back to the rich card.
const pic = { attachments: [{ content_type: "image/png" }], embeds: [] };
check("only images: the small embed can show it", requiresRichEmbed(pic), false);
check("a file: needs the rich one", requiresRichEmbed({ attachments: [{ content_type: "text/plain" }] }), true);
check("a link embed: needs the rich one", requiresRichEmbed({ embeds: [{ type: "rich" }] }), true);
check("an image embed or a non-Tenor gifv: small is fine", requiresRichEmbed({ embeds: [{ type: "image" }, { type: "gifv", url: "https://giphy.com/x" }] }), false);
check("a Tenor gifv: rich", requiresRichEmbed({ embeds: [{ type: "gifv", url: "https://tenor.com/view/x" }] }), true);
check("components: rich", requiresRichEmbed({ components: [{}] }), true);
check("modes: never / always / prefer", [useAutomod(pic, "never"), useAutomod({ embeds: [{ type: "rich" }] }, "always"), useAutomod(pic, "prefer"), useAutomod({ attachments: [{}] }, "prefer")], [false, true, true, false]);
// What Phoenix is given (describe(), Cinder's UI layer): the automod card is a 400 px row whose first
// child is the 4 px bar, stretched to the card's height.
const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const automodCard = el => nodes(describe(el)).find(n => n.dir === "row" && n.st?.w === 400 && n.c?.[0]?.st?.w === 4);
const automodBar = el => {
    const card = automodCard(el);
    return !!card && card.st.align === 6 && !!card.c[0].st.bg && !nodes(describe(el)).some(n => n.st?.fullWidth);
};
check("default (never): the rich card", automodBar(Plugin.renderMessageAccessory({ message: linking })), false);
Plugin.settings.store.automodEmbeds = "always";
check("always: the small card, same text", [automodBar(Plugin.renderMessageAccessory({ message: linking })), view(linking).text.includes("hello @bob in #general :blob: @mods")], [true, true]);
Plugin.settings.store.automodEmbeds = "prefer";
check("prefer, a file besides the image: the rich card", automodBar(Plugin.renderMessageAccessory({ message: fetching })), false);
Plugin.settings.store.automodEmbeds = "never";

// The rich card has the colour of Discord's embeds (here the one for where the theme isn't known). With
// messageBackgroundColor the message has a darker box of its own in it: [colour, width, the message in it, the place in it].
const surfaces = () => nodes(describe(Plugin.renderMessageAccessory({ message: linking }))).filter(n => n.st?.bg && n.c)
    .map(n => [n.st.bg, n.st.w ?? 0, JSON.stringify(n).includes("hello @bob"), JSON.stringify(n).includes("Server")]);
check("the card's colour", surfaces(), [[0x2b2d31ff, 432, true, true]]);
Plugin.settings.store.messageBackgroundColor = true;
check("messageBackgroundColor: a darker box around the message alone", surfaces(), [[0x2b2d31ff, 448, true, true], [0x1e1f22ff, 0, true, false]]);
Plugin.settings.store.messageBackgroundColor = false;

// A message that can't be fetched: asked for once, then nothing.
requests.length = 0;
answer = () => [200, "[]"];
const gone = msg("400000000000000005", GEN, link(GEN, "400000000000000099"));
view(gone); await settle(); view(gone); await settle();
check("missing message: asked once, no card", [requests.filter(r => r.includes("around=")).length, view(gone)], [1, null]);

// Channels you can't see, unknown channels, the list, the 5-link cap.
requests.length = 0;
check("channel you can't see: no card, no request", [view(msg("400000000000000006", GEN, link(SECRET, "400000000000000001"))), requests.length], [null, 0]);
check("unknown channel: no card", view(msg("400000000000000007", GEN, link("999999999999999999", "400000000000000001"))), null);
check("a link inside <...> (no embed) is left alone", view(msg("400000000000000008", GEN, `<${link(GEN, "400000000000000001")}>`)), null);

gw("MESSAGE_CREATE", msg("400000000000000020", DM, "in the dm"));
v = view(msg("400000000000000009", GEN, link(DM, "400000000000000020", "@me")));
check("DM link: Direct Message - @name", v.text.includes("Direct Message - @Alice"), true);

Plugin.settings.store.idList = GEN;
check("blacklisted channel: no card", view(linking), null);
Plugin.settings.store.listMode = "whitelist";
check("whitelisted channel: card", view(linking) !== null, true);
check("whitelist: others left out", view(msg("400000000000000010", GEN, link(DM, "400000000000000020", "@me"))), null);
Plugin.settings.store.listMode = "blacklist";
Plugin.settings.store.idList = "";

for (let i = 21; i <= 27; i++) gw("MESSAGE_CREATE", msg(`4000000000000000${i}`, GEN, `n${i}`));
const many = msg("400000000000000011", GEN, [21, 22, 22, 23, 24, 25, 26, 27].map(i => link(GEN, `4000000000000000${i}`)).join(" "));
check("at most 5 cards, each message once", ["n21", "n22", "n23", "n24", "n25", "n26"].map(t => view(many).text.includes(t)), [true, true, true, true, true, false]);

check("forwarded-message previews get no card", Plugin.renderMessageAccessory({ message: linking, isMessageSnapshot: true }), null);
check("timestamps as Discord shows them (relative)", /^\d+ years ago$/.test(plainText("<t:0:R>")), true);
requests.length = 0;
messageCache.clear();
view(gone); await settle();
check("clearing the cache asks for a missing message again", requests.length, 1);

check("sizes: KB, MB, and GB past 1 GB (not 2048.0 MB)",
    fileLines({ attachments: [{ filename: "a", size: 2048 }, { filename: "b", size: 5 * 1048576 }, { filename: "c", size: 2 * 1073741824 }] }).map(l => l.match(/[\d.]+ [KMG]?B/)?.[0]),
    ["2.0 KB", "5.0 MB", "2.0 GB"]);
// ---- a chat full of links ----
{
    const ids = Array.from({ length: 50 }, (_, i) => `4100000000000000${10 + i}`);
    const links = ids.map((id, i) => msg(`4200000000000000${10 + i}`, GEN, link(GEN, id)));
    const asked = () => requests.filter(r => r.includes("around=")).map(r => /around=(\d+)/.exec(r)[1]), fresh = async () => { for (let i = 0; i < 400; i++) await wait(1000); messageCache.clear(); requests.length = 0; };   // what still waits comes first
    const draw = () => links.map(view).filter(Boolean).length;   // as Cinder does: all of them, once a second
    const pass = async s => { for (let i = 0; i < s; i++) { draw(); await wait(1000); } };
    let status = 200, extra = {};
    answer = url => status === 200 ? [200, JSON.stringify([msg(/around=(\d+)/.exec(url)[1], GEN, "linked")])] : [status, JSON.stringify(extra)];

    await fresh();
    draw(); draw();
    await wait(0);
    check("drawn: one request, for the newest", asked(), [ids[49]]);
    await pass(10);
    check("ten seconds later: one at a time, the newest first", [asked().length <= 6, asked().length >= 5, asked()], [true, true, ids.slice(-asked().length).reverse()]);
    await pass(120);
    check("in the end each once, and all have their preview", [asked().length, new Set(asked()).size, draw()], [50, 50, 50]);
    await pass(60);
    check("and never again", asked().length, 50);

    await fresh();
    await pass(4);
    const before = asked().length;
    C.setSelected(DM);
    for (let i = 0; i < 60; i++) await wait(1000);
    check("the user leaves the chat: no more requests", [before > 0, asked().length], [true, before]);
    C.setSelected(GEN);
    await pass(120);
    check("and comes back: the others follow, none twice", [asked().length, new Set(asked()).size], [50, 50]);

    await fresh();
    status = 429; extra = { retry_after: 100, message: "rate limited" };
    await pass(99);
    check("a rate limit: it waits as long as Discord says", asked().length, 1);
    await pass(3);
    check("then one more", asked().length, 2);
    status = 500; extra = {};
    await fresh();
    await pass(60);
    const minute = asked().length;
    await pass(3600);
    check("errors of Discord's: fewer and fewer, at most one in five minutes", [minute <= 5, asked().length - minute <= 14, asked().length > minute], [true, true, true]);
    status = 200;
    await pass(301 + 120);
    check("it works again: all get their preview", draw(), 50);

    // As without internet: Cinder answers with status 0 and an error.
    await fresh();
    const { rest } = globalThis.__native;
    globalThis.__native.rest = (id, method, url) => { requests.push(`${method} ${url}`); setImmediate(() => globalThis.__cinderRestDone(id, 0, "", "network")); return true; };
    await pass(30);
    check("no internet: a few tries", asked().length <= 5, true);
    globalThis.__native.rest = rest;
    await pass(60 + 120);
    check("back online: nothing was given up", draw(), 50);

    // Discord takes ten seconds to answer.
    await fresh();
    let open = 0, most = 0;
    globalThis.__native.rest = (id, method, url) => {
        requests.push(`${method} ${url}`);
        most = Math.max(most, ++open);
        C.timers.setTimeout(() => { open--; const [code, body] = answer(url); globalThis.__cinderRestDone(id, code, body, ""); }, 10_000);
        return true;
    };
    await pass(65);
    check("slow answers: never two at once, and none twice", [most, asked().length, new Set(asked()).size], [1, 6, 6]);
    globalThis.__native.rest = rest;
    await pass(15);

    await fresh();
    draw();
    await wait(0);
    Plugin.stop();
    for (let i = 0; i < 60; i++) await wait(1000);
    check("switched off: nothing more is asked for", asked().length, 1);
    Plugin.start();

    // ---- off and on again changes nothing about the waiting ----
    const offOn = async ms => { Plugin.stop(); await wait(ms); Plugin.start(); draw(); await wait(0); };
    await fresh();
    status = 429; extra = { retry_after: 100 };
    draw(); await wait(0);
    status = 200;
    await offOn(500);
    await pass(98);
    check("off and on during a rate limit: it still waits as long as Discord said", asked().length, 1);
    await pass(3);
    check("and then goes on", asked().length, 2);
    await fresh();
    draw(); await wait(0);
    await offOn(100);
    check("the pause between two requests as well", asked().length, 1);
    await wait(1500);
    check("and no longer than that", asked().length, 2);
    await fresh();
    let answers = [], hold = true;   // hold: Discord's answers come when the test says so
    globalThis.__native.rest = (id, method, url) => { requests.push(`${method} ${url}`); answers.push(() => { const [code, body] = answer(url); globalThis.__cinderRestDone(id, code, body, code < 300 ? "" : `HTTP ${code}`); }); if (!hold || !url.includes("around=")) setImmediate(answers.pop()); return true; };
    const reply = async () => { answers.shift()(); await wait(0); };
    draw(); await wait(0);
    for (let i = 0; i < 5; i++) await offOn(1000);
    await pass(10);
    check("off and on while a request is under way: never a second one", asked().length, 1);
    Plugin.stop();
    status = 429; extra = { retry_after: 50 };
    await reply();
    for (let i = 0; i < 10; i++) await wait(1000);
    Plugin.start();
    await pass(38);
    check("its answer comes while it is off, a rate limit: that counts too", asked().length, 1);
    await pass(4);
    check("then the next one", asked().length, 2);
    status = 200;
    await reply();
    check("and its answer is shown", draw(), 1);

    hold = false; while (answers.length) await reply();
    await fresh();
    hold = true;
    draw(); await wait(0);
    Plugin.stop();
    status = 500; extra = {};
    await reply();
    for (let i = 0; i < 600; i++) await wait(1000);
    check("an error comes while it is off: nothing is asked for until it is on", asked().length, 1);
    status = 200;
    Plugin.start();

    hold = false; while (answers.length) await reply();
    await fresh();
    hold = true;
    draw(); await wait(0);
    Plugin.stop();
    const { uiSchedule } = C, { getMessage } = MessageStore;
    let did = [];
    C.uiSchedule = () => { did.push("redraw"); };
    MessageStore.getMessage = () => { did.push("store"); };
    await reply();
    C.uiSchedule = uiSchedule; MessageStore.getMessage = getMessage;
    check("the message comes while it is off: not kept, not drawn, no store read", [did, messageCache.size], [[], 0]);
    Plugin.start();
    draw(); await wait(1400);
    check("but the pause after it counts", asked().length, 1);
    await wait(100);
    check("on again: it is asked for as any other", asked().length, 2);
    await reply();
    draw(); await wait(1500);
    Plugin.stop(); await wait(200); Plugin.start(); draw();
    await reply();
    check("off and on before the answer: it is shown", draw(), 2);

    hold = false;
    for (let i = 0; i < 50 && answers.length; i++) await reply();
    await fresh();
    hold = true;
    view(links[48]); await wait(0);
    ready(BOB);
    C.setSelected(GEN);
    view(links[48]);
    await reply();
    check("same link for the next account: discard the old answer", messageCache.size, 0);
    await wait(1499);
    check("the old pause still counts", asked().length, 1);
    await wait(1);
    check("the new account asks once for itself", asked().length, 2);
    await reply();
    check("the new answer is displayed", view(links[48])?.text.includes("linked"), true);
    const previousSchedule = C.uiSchedule;
    let urgent = false;
    C.uiSchedule = soon => { urgent ||= !!soon; };
    C.http("req:POST /auth/logout", "/auth/logout", 0, "");
    C.uiSchedule = previousSchedule;
    check("logout hides a visible preview immediately", [urgent, view(links[48]), messageCache.size], [true, null, 0]);
    ready(ME);
    C.setSelected(GEN);
    check("a changed login clears the cache before rendering", [view(links[48]), messageCache.size], [null, 0]);

    // ---- what changed between wanting and asking, and between asking and the answer ----
    const again = async () => { hold = false; while (answers.length) await reply(); await fresh(); hold = true; };
    let [a, b, c] = links;
    await again();
    const idOf = m => /(\d+)$/.exec(m.content)[1];
    [a, b, c].map(view); await wait(0);      // c is asked for, b and a wait
    gw("MESSAGE_CREATE", msg(idOf(b), GEN, "came by itself"));
    await reply();
    await wait(1500);
    check("Discord sent it meanwhile: not asked for, and its preview is there", [asked(), view(b).text.includes("came by itself")], [[idOf(c), idOf(a)], true]);
    messageCache.set(`${GEN}:${idOf(a)}`, msg(idOf(a), GEN, "also by itself"));   // the preview works,
    const nothing = answer;
    answer = () => [200, "[]"];              // and the request that is under way finds nothing
    await reply();
    check("an answer never takes away a preview that is there", view(a)?.text.includes("also by itself"), true);
    answer = nothing;

    [, , , a, b, c] = links;
    await again();
    [a, b, c].map(view); await wait(0);
    Plugin.settings.store.idList = ALICE;    // who wrote the messages with the links
    await reply();
    for (let i = 0; i < 20; i++) await wait(1000);
    check("excluded while it waited: not asked for", asked(), [idOf(c)]);
    Plugin.settings.store.idList = "";
    [a, b, c].map(view); await wait(0);
    check("no longer excluded: asked for, also the one whose answer came while it was", [asked(), answers.length], [[idOf(c), idOf(c)], 1]);

    // Cinder's MessageStore keeps deleted messages, and a row can still hold the message as it was before.
    await again();
    const [queued, pending, shared] = links.slice(12, 15);
    const remove = m => gw("MESSAGE_DELETE", { channel_id: m.channel_id, id: m.id });
    for (const m of [queued, pending, shared]) gw("MESSAGE_CREATE", m);
    view(queued); view(pending);
    await wait(0);
    check("only the newest request is in flight", asked(), [idOf(pending)]);
    remove(queued); remove(pending);
    await reply();
    check("discard the reply after the source was deleted", messageCache.has(`${GEN}:${idOf(pending)}`), false);
    await wait(1500);
    check("skip the queued link when its source is deleted", asked(), [idOf(pending)]);

    await again();
    const other = msg("430000000000000002", GEN, shared.content);
    view(shared); view(other);
    remove(shared);
    await wait(0);
    check("a second live source still needs the preview", asked(), [idOf(shared)]);
    await reply();
    check("the live source has a preview", view(other)?.text.includes("linked"), true);
    check("and so has the deleted one, where MessageLogger keeps it", view(MessageStore.getMessage(GEN, shared.id))?.text.includes("linked"), true);

    await again();
    const late = links[15];
    gw("MESSAGE_CREATE", late); remove(late);
    view(late); view(MessageStore.getMessage(GEN, late.id));
    await wait(0);
    check("a message that is drawn after it was deleted asks for nothing", asked(), []);

    // A moderator deletes many at once: one event for all.
    await again();
    const [waiting, sent] = [msg("430000000000000003", GEN, links[16].content), msg("430000000000000004", GEN, links[17].content)];
    for (const m of [waiting, sent]) { gw("MESSAGE_CREATE", m); view(m); }
    await wait(0);
    gw("MESSAGE_DELETE_BULK", { channel_id: GEN, ids: [waiting.id, sent.id, "1"] });
    await reply();
    check("deleted with others: the answer isn't kept", messageCache.size, 0);
    await wait(1500);
    check("and the link that waited isn't asked for", asked().length, 1);
    gw("MESSAGE_DELETE_BULK", { channel_id: GEN });   // never seen, but must not break the store

    // The store keeps the newest 500 messages of the open chat: older ones that are still drawn can be deleted too.
    const BUSY = "100000000000000013";
    gw("CHANNEL_CREATE", { id: BUSY, type: 0, name: "busy", guild_id: G });
    let newest = 440000000000000000n;
    const evict = () => { for (let i = 0; i < 501; i++) gw("MESSAGE_CREATE", msg(String(newest++), BUSY, "newer")); };
    let source = 410000000000000000n;
    for (const [how, gone] of [["one by one", ms => ms.forEach(remove)], ["at once", ms => gw("MESSAGE_DELETE_BULK", { channel_id: BUSY, ids: ms.map(m => m.id) })]]) {
        await again();
        C.setSelected(BUSY);
        const [waits, sends, twice] = [19, 20, 21].map(i => msg(String(source++), BUSY, links[i].content));
        const lives = msg(String(source++), BUSY, twice.content);
        for (const m of [twice, lives, waits, sends]) { gw("MESSAGE_CREATE", m); view(m); }
        await wait(0);
        evict();
        check(`the store dropped them, then they are deleted ${how}`, [waits, sends, twice].map(m => MessageStore.getMessage(BUSY, m.id)), [undefined, undefined, undefined]);
        gone([waits, sends, twice]);
        await reply();
        check("the answer isn't kept", [asked(), messageCache.size], [[idOf(sends)], 0]);
        view(waits); view(sends);              // their rows are drawn once more before they go
        await wait(1500);
        check("the one that waited isn't asked for, one that another message links is", asked(), [idOf(sends), idOf(twice)]);
        await reply();
        check("and that one has its preview", view(lives)?.text.includes("linked"), true);
        await wait(1500);
        check("nothing else is asked for", asked().length, 2);
        C.setSelected(GEN);
    }

    // The same link in a message that comes while the request is under way.
    await again();
    const first = msg("430000000000000005", GEN, links[18].content), second = msg("430000000000000006", GEN, links[18].content);
    for (const m of [first, second]) gw("MESSAGE_CREATE", m);
    view(first);
    await wait(0);
    view(second);
    remove(first);
    await reply();
    check("the message that came later has the preview", view(second)?.text.includes("linked"), true);
    await wait(1500);
    check("asked for once", asked().length, 1);

    // ---- the same link in two chats ----
    await again();
    globalThis.__native.rest = rest;
    const here = links[7], there = msg("430000000000000001", DM, here.content);
    view(here);
    C.setSelected(DM);                       // before the first request goes out
    view(there);
    await wait(0);
    check("the other chat's link is asked for at once, once", asked(), [idOf(here)]);
    check("and has its preview", view(there)?.text.includes("linked"), true);
    C.setSelected(GEN);
    await fresh();
    status = 500; extra = {};
    view(here); await wait(0);
    status = 200;
    C.setSelected(DM); view(there); C.setSelected(GEN);
    await wait(3000);
    check("wanted by both, back in the first: asked for", [asked().length, view(here)?.text.includes("linked")], [2, true]);
}
// Pictures marked as spoilers: covered, and not even loaded, until they are clicked.
{
    const png = (n, extra = {}) => ({ id: n, content_type: "image/png", filename: `${n}.png`, url: `https://cdn.discordapp.com/attachments/1/2/${n}.png`, width: 400, height: 200, ...extra });
    const shows = id => view(msg("4000000000000009" + id, GEN, link(GEN, "4100000000000000" + id)));
    const cover = v => v.text.filter(t => t.includes("Spoiler, click to show")).length;
    const pics = v => v.img.filter(u => u.includes("/attachments/") || u.includes("example.com"));
    const click = el => {
        if (el == null || typeof el !== "object") return false;
        if (Array.isArray(el)) return el.some(click);
        if (typeof el.type === "function") return click(el.type(el.props ?? {}));
        if (el.props?.onClick) { el.props.onClick(); return true; }
        return click(el.props?.children);
    };
    gw("MESSAGE_CREATE", msg("410000000000000011", GEN, "", { attachments: [png("open"), png("flag", { flags: 8 }), png("name", { filename: "SPOILER_name.png" })] }));
    check("a spoiler by its flag and one by its name are covered, the open one is not", [pics(shows("11")).map(u => u.split("/").pop()), cover(shows("11"))], [["open.png"], 2]);
    const el = Plugin.renderMessageAccessory({ message: msg("400000000000000911", GEN, link(GEN, "410000000000000011")) });
    check("a click", click(el), true);
    check("shows that one and leaves the other covered", [pics(shows("11")).map(u => u.split("/").pop()), cover(shows("11"))], [["open.png", "flag.png"], 1]);
    gw("MESSAGE_CREATE", msg("410000000000000014", GEN, "", { attachments: [png("flag", { flags: 8 })] }));
    check("same URL on another message stays covered", [pics(shows("14")), cover(shows("14"))], [[], 1]);
    const embed = url => ({ type: "image", url, thumbnail: { url, width: 100, height: 100 } });
    gw("MESSAGE_CREATE", msg("410000000000000012", GEN, "look ||https://example.com/a.png|| and https://example.com/b.png", { embeds: [embed("https://example.com/a.png"), embed("https://example.com/b.png")] }));
    check("a picture from a link in hidden text is covered, the other link's is not", [pics(shows("12")), cover(shows("12"))], [["https://example.com/b.png"], 1]);
    stored.set("MessageLinkEmbeds.automodEmbeds", JSON.stringify("always"));
    gw("MESSAGE_CREATE", msg("410000000000000013", GEN, "", { attachments: [png("small", { flags: 8 })] }));
    check("the small preview covers it too", [pics(shows("13")), cover(shows("13"))], [[], 1]);
    ready(BOB);
    C.setSelected(GEN);
    gw("MESSAGE_CREATE", msg("410000000000000011", GEN, "", { attachments: [png("flag", { flags: 8 })] }));
    click(el);
    check("a revealed spoiler and an old click both stay with the previous login", [pics(shows("11")), cover(shows("11"))], [[], 1]);
}

{
    ready(ME);
    C.setSelected(GEN);
    Plugin.settings.store.automodEmbeds = "never";
    requests.length = 0;
    const target = "490000000000000001";
    const url = link(GEN, target);
    const source = msg("490000000000000002", GEN, url);
    gw("MESSAGE_CREATE", msg(target, GEN, "visible target"));
    gw("MESSAGE_CREATE", source);
    check("ordinary source", view(source)?.text.includes("visible target"), true);
    gw("MESSAGE_UPDATE", { id: source.id, channel_id: GEN, content: "||" + url + "||" });
    check("a link hidden by a later edit", view(source), null);
    check("no automatic card in a spoiler", view(msg("490000000000000003", GEN, "ok ||a `||` \n " + url + "||")), null);
    check("a second visible link can still show the card",
        view(msg("490000000000000004", GEN, "||" + url + "|| " + url))?.text.includes("visible target"), true);
    const missing = link(GEN, "490000000000000005");
    view(msg("490000000000000006", GEN, "||" + missing + "||"));
    await settle();
    check("no lookup for hidden links", requests, []);
    const pic = "https://example.com/a.png";
    const make = (id, content = "") => {
        gw("MESSAGE_CREATE", msg(id, GEN, content, { embeds: [{ type: "image", url: pic, image: { url: pic, width: 40, height: 20 } }] }));
        return view(msg("490000000000000007", GEN, link(GEN, id)));
    };
    check("a covered URL past literal bars", make("490000000000000008", "||a `||` " + pic + "||").img.includes(pic), false);
    check("same URL after normalizing the host", make("490000000000000009", "||https://EXAMPLE.com/a.png||").img.includes(pic), false);
    check("literal bars in code are not spoilers", make("490000000000000010", "`||" + pic + "||`").img.includes(pic), true);
    check("marked file names stay hidden", fileLines({ attachments: [
        { filename: "SPOILER_plot.txt" }, { filename: "outcome.txt", flags: 8 }, { filename: "ordinary.txt" }
    ] }), ["📎 spoiler attachment", "📎 spoiler attachment", "📎 ordinary.txt"]);
}
done();
