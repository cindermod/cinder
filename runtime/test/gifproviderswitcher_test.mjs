// Node test: GifProviderSwitcher. Phoenix's /gifs responses (search, suggestions, trending, trending
// GIFs) are answered from Tenor or Giphy in Discord's shapes, with Phoenix's media format and locale;
// Klipy (or a failing or slow provider) keeps Discord's; picking a GIF is reported to Tenor.
// Run: node runtime/test/gifproviderswitcher_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-gifproviderswitcher-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin, replacement, describe } from ${JSON.stringify(path.join(R, "plugins/gifProviderSwitcher/index.ts"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
let now = 1000, waits = 0;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    waitIO: ms => { waits++; now += ms; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, replacement, describe } = await import(pathToFileURL(bundle).href);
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

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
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
check("the log's shape of an array answer", describe([{ id: "1", src: "a.gif", gif_src: "b.gif", preview: "c.png", width: 2, height: 3 }]),
    'array(1) first {id, src, gif_src, preview, width, height} src="a.gif" gif_src="b.gif" preview="c.png" width=2 height=3');
check("the log's shape of an object answer: its keys and its list's first item", describe({ categories: [], gifs: [{ src: "x" }], total: 1 }),
    'object {categories, gifs, total} gifs[1] first {src} src="x" gif_src=undefined preview=undefined width=undefined height=undefined');
check("the log's shape of nothing", [describe(undefined), describe([]), describe("")], ["undefined", "array(0)", '""']);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
