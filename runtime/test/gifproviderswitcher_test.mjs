// Node test: GifProviderSwitcher. Phoenix's /gifs responses (search, suggestions, trending, trending
// GIFs) are answered from Tenor or Giphy in Discord's shapes, with Phoenix's media format and locale;
// Klipy (or a failing or slow provider) keeps Discord's; picking a GIF is reported to Tenor. /tenor
// opens a window with the provider's results, and only a click sends one.
// Run: node runtime/test/gifproviderswitcher_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map([["Cinder.welcomeSeen", "true"]]);
let closing, deferClose = false;
let held = false, now = 1000, waits = 0;
const C = bootCinder({
    changesHeld: () => held,
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    waitIO: ms => { waits++; now += ms; },
    toast: msg => { toasts.push(msg); return true; }, uiSet: (slot, json) => uiSlots.set(slot, json),
    imageMarker: src => `[img:${src}]`,
    modalOpen: () => windows, modalClose: key => { if (deferClose) closing = key; else C.modalClosed(key); },
    rest: (id, method, url, body) => {
        sent.push([method, url, JSON.parse(body).content]);
        queueMicrotask(() => globalThis.__cinderRestDone(id, String(restStatus), "{}", restStatus === 200 ? "" : `HTTP ${restStatus}`));
        return true;
    },
});
const toasts = [], sent = [], uiSlots = new Map();
let windows = true, restStatus = 200;
const [{ default: Plugin, replacement }, { fit }, { renderAll }] = await bundle(["plugins/gifProviderSwitcher/index.ts", "plugins/gifProviderSwitcher/command.tsx", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();
const s = Plugin.settings.store;

// fetch: requests recorded; answered by `answer(url)` (an Error is a network failure).
const requests = [];
let answer = () => ({ status: 200, json: {} });
globalThis.fetch = async url => {
    requests.push(String(url));
    const a = answer(String(url));
    if (a instanceof Error) throw a;
    const text = JSON.stringify(a.json);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => JSON.parse(text) };
};

const q = url => Object.fromEntries(new URL(url).searchParams);
const reset = () => { requests.length = 0; };

const tenorItem = id => ({ id, title: "", h1_title: `gif ${id}`, itemurl: `https://tenor.com/view/${id}`, media: [{
    gif: { url: `https://media.tenor.com/${id}/a.gif`, preview: "", dims: [498, 280] },
    webp: { url: `https://media.tenor.com/${id}/a.webp`, preview: `https://media.tenor.com/${id}/p.png`, dims: [498, 280] },
    tinywebm: { url: `https://media.tenor.com/${id}/a.webm`, preview: `https://media.tenor.com/${id}/pw.png`, dims: [220, 124] },
    tinymp4: { url: `https://media.tenor.com/${id}/a.mp4`, preview: `https://media.tenor.com/${id}/pm.png`, dims: [320, 180] },
    tinygif: { url: `https://media.tenor.com/${id}/t.gif`, preview: `https://media.tenor.com/${id}/pg.png`, dims: [220, 124] },
}] });

// ---- Tenor (the default) ----
check("default provider is Tenor", s.provider, "tenor");
reset();
answer = url => url.includes("/search?") ? { status: 200, json: { results: [tenorItem("1"), tenorItem("2")], next: "" } } : { status: 200, json: {} };
let r = await replacement("GET /gifs/search", "/gifs/search?q=cat&media_format=tinywebp&provider=klipy&locale=en-GB&limit=50", []);
check("search: Discord's GIF shape, webp for tinywebp", r[0], { id: "1", title: "gif 1", url: "https://tenor.com/view/1", gif_src: "https://media.tenor.com/1/a.gif",
    src: "https://media.tenor.com/1/a.webp", width: 498, height: 280, preview: "https://media.tenor.com/1/p.png" });
check("search: the Tenor request (query, Phoenix's locale, limit)", [new URL(requests[0]).origin + new URL(requests[0]).pathname, q(requests[0])],
    ["https://api.tenor.com/v1/search", { key: "3Z0688EVWYKH", locale: "en_gb", q: "cat", limit: "50" }]);
r = await replacement("GET /gifs/search", "/gifs/search?q=cat&media_format=webm", []);
check("search: webm asked for, Tenor's tinywebm", r[0].src, "https://media.tenor.com/1/a.webm");
const srcFor = async mf => (await replacement("GET /gifs/search", `/gifs/search?q=cat${mf === null ? "" : `&media_format=${mf}`}`, []))[0].src;
check("search: each format as asked (mp4, tinymp4, gif, tinygif)", [await srcFor("mp4"), await srcFor("tinymp4"), await srcFor("gif"), await srcFor("tinygif")],
    ["https://media.tenor.com/1/a.mp4", "https://media.tenor.com/1/a.mp4", "https://media.tenor.com/1/t.gif", "https://media.tenor.com/1/t.gif"]);
r = await replacement("GET /gifs/search", "/gifs/search?q=cat", []);
check("search: none asked (Phoenix): played as video like Discord's, mp4 in src and preview, its size, the GIF to send",
    { src: r[0].src, preview: r[0].preview, gif_src: r[0].gif_src, width: r[0].width, height: r[0].height },
    { src: "https://media.tenor.com/1/a.mp4", preview: "https://media.tenor.com/1/a.mp4", gif_src: "https://media.tenor.com/1/a.gif", width: 320, height: 180 });
requests.length = 0;
check("search: no search text in the path: Discord's results stay, Tenor not asked", [await replacement("GET /gifs/search", "/gifs/search", []), await replacement("GET /gifs/search", "/gifs/search?q=&limit=50", []), requests.length], [undefined, undefined, 0]);
r = await replacement("GET /gifs/search", "/gifs/search?q=cat&media_format=mp4", []);
check("search: mp4 asked (what Phoenix sends): the same, video in src and preview", [r[0].src, r[0].preview, r[0].width], ["https://media.tenor.com/1/a.mp4", "https://media.tenor.com/1/a.mp4", 320]);
const previewFor = async mf => (await replacement("GET /gifs/search", `/gifs/search?q=cat&media_format=${mf}`, []))[0].preview;
check("search: webm is a video too; webp and gif keep Tenor's still preview", [await previewFor("webm"), await previewFor("tinywebp"), await previewFor("gif")],
    ["https://media.tenor.com/1/a.webm", "https://media.tenor.com/1/p.png", "https://media.tenor.com/1/pg.png"]);
answer = () => ({ status: 200, json: { results: [{ ...tenorItem("3"), media: [{ gif: tenorItem("3").media[0].gif, webp: tenorItem("3").media[0].webp }] }] } });
check("search: a GIF missing the asked format falls back to its GIF", await srcFor("mp4"), "https://media.tenor.com/3/a.gif");

reset();
answer = () => ({ status: 200, json: { results: ["cat dance", "cat meme"] } });
check("suggestions", await replacement("GET /gifs/suggest", "/gifs/suggest?q=cat&locale=en-US", []), ["cat dance", "cat meme"]);
check("suggestions: nothing asked for an empty query", [await replacement("GET /gifs/suggest", "/gifs/suggest?q=", []), requests.length], [undefined, 1]);

reset();
answer = () => ({ status: 200, json: { results: [tenorItem("9")] } });
r = await replacement("GET /gifs/trending-gifs", "/gifs/trending-gifs?media_format=tinywebp&limit=20", []);
check("trending GIFs", [r.length, r[0].id, new URL(requests[0]).pathname, q(requests[0]).limit], [1, "9", "/v1/trending", "20"]);

reset();
answer = () => ({ status: 200, json: { tags: [{ searchterm: "happy", image: "https://media.tenor.com/h.gif" }, { searchterm: "sad", image: "https://media.tenor.com/s.gif" }] } });
const discordTrending = { categories: [{ name: "klipy", src: "k" }], gifs: [{ id: "k1", src: "k.webp", width: 100, height: 50 }] };
r = await replacement("GET /gifs/trending", "/gifs/trending?media_format=tinywebp&locale=en-US", discordTrending);
check("trending: Tenor's categories, its first image as the preview", r, {
    categories: [{ name: "happy", src: "https://media.tenor.com/h.gif" }, { name: "sad", src: "https://media.tenor.com/s.gif" }],
    gifs: [{ id: "k1", src: "https://media.tenor.com/h.gif", width: 100, height: 50, gif_src: "https://media.tenor.com/h.gif", preview: "https://media.tenor.com/h.gif" }],
});
reset();
await replacement("GET /gifs/trending", "/gifs/trending", discordTrending);
check("trending: categories kept, not asked again", requests.length, 0);

// ---- failures keep Discord's ----
reset();
answer = () => ({ status: 500, json: {} });
let threw = false;
try { await replacement("GET /gifs/search", "/gifs/search?q=dog", []); } catch { threw = true; }
check("a failing provider rejects (the handler then keeps Discord's)", threw, true);

// ---- the REST handler waits for the provider (Cinder's waitIO runs the network callbacks; Node
// can't run promise callbacks inside a synchronous wait, so only the give-up path is checked here)
globalThis.fetch = () => new Promise(() => { });   // never answers
const t0 = now;
check("handler: provider too slow, Discord's body kept", C.http("res:GET /gifs/search", "/gifs/search?q=dog", 200, "[]"), "");
check("handler: gave up after 4 s", now - t0 >= 4000 && now - t0 < 4100, true);

// ---- Giphy ----
s.provider = "giphy";
const giphyItem = id => ({ id, title: `g${id}`, url: `https://giphy.com/gifs/${id}`, images: {
    original: { url: `https://media.giphy.com/${id}/giphy.gif`, width: "480", height: "270" },
    fixed_height: { url: `https://media.giphy.com/${id}/200.gif`, width: "356", height: "200", webp: `https://media.giphy.com/${id}/200.webp`, mp4: `https://media.giphy.com/${id}/200.mp4` },
    fixed_height_still: { url: `https://media.giphy.com/${id}/200_s.gif`, width: "356", height: "200" },
} });
reset();
globalThis.fetch = async url => { requests.push(String(url)); return { ok: true, status: 200, json: async () => ({ data: [giphyItem("a"), giphyItem("a"), giphyItem("b")] }) }; };
r = await replacement("GET /gifs/search", "/gifs/search?q=cat&media_format=tinywebp&locale=zh-TW&limit=10", []);
check("giphy: deduped, Discord's shape, webp", [r.length, r[0]], [2, { id: "a", title: "ga", url: "https://giphy.com/gifs/a", gif_src: "https://media.giphy.com/a/giphy.gif",
    src: "https://media.giphy.com/a/200.webp", width: 356, height: 200, preview: "https://media.giphy.com/a/200_s.gif" }]);
check("giphy: the request (lang from Phoenix's locale)", [new URL(requests[0]).pathname, q(requests[0])], ["/v1/gifs/search",
    { api_key: "Gc7131jiJuvI7IdN0HZ1D7nh0ow5BU6g", lang: "zh-TW", q: "cat", limit: "10", offset: "0" }]);
const giphySrc = async mf => (await replacement("GET /gifs/search", `/gifs/search?q=cat${mf === null ? "" : `&media_format=${mf}`}`, []))[0].src;
check("giphy: mp4 for mp4, webm (no webm on Giphy) and none (Phoenix), the GIF for gif", [await giphySrc("mp4"), await giphySrc("webm"), await giphySrc("tinygif"), await giphySrc(null)],
    ["https://media.giphy.com/a/200.mp4", "https://media.giphy.com/a/200.mp4", "https://media.giphy.com/a/200.gif", "https://media.giphy.com/a/200.mp4"]);
r = await replacement("GET /gifs/search", "/gifs/search?q=cat", []);
check("giphy: none asked: the mp4 as preview too", [r[0].preview, r[0].gif_src], ["https://media.giphy.com/a/200.mp4", "https://media.giphy.com/a/giphy.gif"]);
r = await replacement("GET /gifs/search", "/gifs/search?q=cat&media_format=mp4", []);
check("giphy: mp4 asked (what Phoenix sends): the mp4 as preview too", r[0].preview, "https://media.giphy.com/a/200.mp4");

// ---- Klipy: Discord's own ----
s.provider = "klipy";
reset();
check("klipy: Discord's answers kept, nothing asked", [await replacement("GET /gifs/search", "/gifs/search?q=cat", []), requests.length], [undefined, 0]);

// ---- picking a GIF ----
s.provider = "tenor";
reset();
globalThis.fetch = async url => { requests.push(String(url)); return { ok: true, status: 200, json: async () => ({}) }; };
check("select: Discord's request left as is", C.http("req:POST /gifs/select", "/gifs/select", 0, JSON.stringify({ id: "123", q: "cat" })), "");
await new Promise(r => setImmediate(r));
check("select: Tenor's registershare told", [new URL(requests[0]).pathname, q(requests[0]).id, q(requests[0]).q], ["/v1/registershare", "123", "cat"]);

// ---- /tenor ----
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [] } }));
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick?.(); renderAll(); };
const tree = () => JSON.parse([...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([, v]) => v).pop() ?? "null");
const tiles = () => nodes(tree()).filter(x => x.click && text(x).startsWith("[img:"));
const run = async line => { const ran = C.runCommand(line, "77"); await settle(); return ran; };

reset(); s.provider = "klipy";
globalThis.fetch = async url => { requests.push(String(url)); return { ok: true, status: 200, json: async () => ({ results: [] }) }; };
await run("/tenor cat");
check("/tenor: Klipy stays in the picker and the command uses Tenor", [s.provider, new URL(requests[0]).hostname, toasts.at(-1), tree()],
    ["klipy", "api.tenor.com", "Tenor found no GIFs", null]);

reset(); s.provider = "tenor";
globalThis.fetch = async url => { requests.push(String(url)); return { ok: true, status: 200, json: async () => url.includes("/search?") ? { results: [tenorItem("1"), tenorItem("2")] } : {} }; };
check("/tenor: a command of Cinder's", await run("/tenor happy cat"), true);
check("/tenor: the whole line is the search", [q(requests[0]).q, q(requests[0]).limit], ["happy cat", "12"]);
check("/tenor: the results as pictures, nothing sent yet", [tiles().length, text(tree()).includes("Tenor: happy cat"), sent], [2, true, []]);
restStatus = 500;
C.uiClick(tiles()[1].click, 0); await settle();
check("/tenor: not sent: says so, the window stays, Tenor isn't told", [toasts.at(-1), tiles().length, requests.length], ["The GIF could not be sent", 2, 1]);
restStatus = 200; sent.length = 0;
C.uiClick(tiles()[1].click, 0); C.uiClick(tiles()[1].click, 0); await settle(); await settle();
check("/tenor: a click sends that GIF once, to that channel, and closes", [sent, tree()], [[["POST", "/channels/77/messages", "https://tenor.com/view/2"]], null]);
check("/tenor: Tenor is told", [new URL(requests.at(-1)).pathname, q(requests.at(-1)).id], ["/v1/registershare", "2"]);
s.provider = "giphy"; reset();
globalThis.fetch = async url => { requests.push(String(url)); return { ok: true, status: 200, json: async () => ({ data: [] }) }; };
await run("/tenor cat");
check("/tenor: follows the provider; no results", [new URL(requests[0]).hostname, toasts.at(-1), tree()], ["api.giphy.com", "Giphy found no GIFs", null]);
globalThis.fetch = async () => ({ ok: false, status: 503 });
await run("/tenor cat");
check("/tenor: the provider fails", [toasts.at(-1), tree()], ["Giphy did not answer", null]);
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, users: [{ id: "5", username: "eve", global_name: "Eve" }],
    private_channels: [{ id: "500", type: 1, recipient_ids: ["5"] }, { id: "501", type: 3, recipient_ids: ["5"] }, { id: "502", type: 3, name: "Friends", recipient_ids: ["5"] }],
    guilds: [{ id: "70", name: "Home", owner_id: "9", roles: [], channels: [{ id: "77", type: 0, name: "general" }] }] } }));
s.provider = "tenor";
globalThis.fetch = async url => ({ ok: true, status: 200, json: async () => url.includes("/search?") ? { results: [tenorItem("1")] } : {} });
const said = [];
for (const ch of ["77", "500", "501", "502", "999"]) {
    C.runCommand("/tenor cat", ch); await settle();
    said.push(/send it to (.*?)(\[img|✕|$)/.exec(text(tree()))?.[1]);
    for (const [k, v] of uiSlots) if (k.startsWith("modal:") && v) C.modalClosed(k.slice(6));
}
check("/tenor: says where the GIF goes", said, ["#general", "Eve", "the group", "Friends", "the channel you typed it in"]);
check("/tenor: pictures keep their shape", [fit(498, 280), fit(100, 400), fit(0, 0)], [{ width: 170, height: 96 }, { width: 30, height: 120 }, { width: 170, height: 120 }]);

const beforeSend = sent.length;
await run("/tenor cat");
const oldTile = tiles()[0].click;
deferClose = true;
held = true; C.accountsChanged();
held = false; C.accountsChanged();
C.uiClick(oldTile, 0);
deferClose = false;
C.modalClosed(closing);
await settle();
check("a second account retires tiles and late clicks", [tree(), sent.length], [null, beforeSend]);

let release;
globalThis.fetch = () => new Promise(resolve => { release = () => resolve({ ok: true, status: 200, json: async () => ({ results: [tenorItem("1")] }) }); });
await run("/tenor delayed");
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "2", username: "other" }, guilds: [] } }));
release();
await settle();
check("a late result cannot open for another login", [tree(), sent.length], [null, beforeSend]);
globalThis.fetch = () => new Promise(resolve => { release = () => resolve({ ok: true, status: 200, json: async () => ({ tags: [{ searchterm: "old", image: "old" }] }) }); });
const late = replacement("GET /gifs/trending", "/gifs/trending", discordTrending);
s.provider = "giphy";
s.provider = "tenor";
release();
check("a previous provider selection cannot refill the cache", await late, undefined);
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ tags: [{ searchterm: "new", image: "new" }] }) });
check("the new selection gets fresh categories", (await replacement("GET /gifs/trending", "/gifs/trending", discordTrending))?.categories?.[0]?.name, "new");
done();
