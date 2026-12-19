// Node test: MessageLinkEmbeds through the real cinder.js and stores. A message that links another
// gets a card under it (where, author, time, text with mentions by name, images); messages not in
// the store are fetched once over REST (the history around them); links to channels you can't see,
// listed ids and more than 5 links are left out as in Vencord.
// Run: node runtime/test/messagelinkembeds_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-messagelinkembeds-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin, messageCache, plainText, requiresRichEmbed, useAutomod, fileLines } from ${JSON.stringify(path.join(R, "plugins/messageLinkEmbeds/index.tsx"))};\nexport { describe } from "cinder/ui";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
const requests = [];
let answer = () => [200, "[]"];
let now = 1000;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        requests.push(`${method} ${url}`);
        const [status, body] = answer(url);
        setImmediate(() => globalThis.__cinderRestDone(id, status, body, ""));
        return true;
    },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, messageCache, plainText, requiresRichEmbed, useAutomod, fileLines, describe } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); now += 1000; };

// Ids long enough for Discord's link pattern (17-20 digits).
const G = "100000000000000001", GEN = "100000000000000010", SECRET = "100000000000000011", DM = "100000000000000012";
const ME = "200000000000000001", ALICE = "200000000000000002", BOB = "200000000000000003";
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: ME, username: "me" },
    users: [{ id: ALICE, username: "alice", global_name: "Alice", avatar: "a1" }, { id: BOB, username: "bob" }],
    guilds: [{ id: G, name: "Forge", icon: "gi", owner_id: BOB, roles: [{ id: G, permissions: P([10, 11]) }, { id: "300000000000000001", name: "mods", permissions: "0" }],
        channels: [{ id: GEN, type: 0, name: "general" }, { id: SECRET, type: 0, name: "secret", permission_overwrites: [{ id: G, type: 0, allow: "0", deny: P([10]) }] }] }],
    merged_members: [[{ user_id: ME, roles: [] }]],
    private_channels: [{ id: DM, type: 1, recipient_ids: [ALICE] }],
} }));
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
check("card: where it is", v.text.includes("Server - #general"), true);
check("card: author and time", [v.text.includes("Alice"), v.text.includes(new Date("2026-12-01T10:00:00.000Z").toLocaleString())], [true, true]);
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

// A message that can't be fetched: asked for once, then nothing.
requests.length = 0;
answer = () => [200, "[]"];
const gone = msg("400000000000000005", GEN, link(GEN, "400000000000000099"));
view(gone); await settle(); view(gone); await settle();
check("missing message: asked once, no card", [requests.length, view(gone)], [1, null]);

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
check("timestamps shown as dates", plainText("<t:0:R>") === new Date(0).toLocaleString(), true);
requests.length = 0;
messageCache.clear();
view(gone); await settle();
check("clearing the cache asks for a missing message again", requests.length, 1);

check("sizes: KB, MB, and GB past 1 GB (not 2048.0 MB)",
    fileLines({ attachments: [{ filename: "a", size: 2048 }, { filename: "b", size: 5 * 1048576 }, { filename: "c", size: 2 * 1073741824 }] }).map(l => l.match(/[\d.]+ [KMG]?B/)?.[0]),
    ["2.0 KB", "5.0 MB", "2.0 GB"]);
process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
