// Node test: Dearrow. A message with a YouTube embed is looked up on DeArrow (once per video) and
// handed back to Phoenix with DeArrow's title and thumbnail; the message menu switches between the
// two; Discord's later updates and history stay dearrowed; settings as in Vencord; stop restores.
// Run: node runtime/test/dearrow_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const injected = [];
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    dataLoad: () => "{}", dataSave: () => { },
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
}, { allowErrors: /Failed to dearrow embed Error\n/ });   // the lookup the test makes fail

// DeArrow's branding API, faked: video id -> response.
const api = {
    aaaaaaaaaaa: { titles: [{ title: ">Why >this works", votes: 2, original: false }], thumbnails: [{ timestamp: 12.5, votes: 1, original: false }] },
    bbbbbbbbbbb: { titles: [{ title: "bad", votes: -1 }], thumbnails: [{ timestamp: 3, votes: 0, original: false }] },
    ccccccccccc: { titles: [{ title: "Only the title", votes: 0 }], thumbnails: [{ votes: 5, original: true }] },
    ddddddddddd: { titles: [], thumbnails: [] },
    eeeeeeeeeee: { titles: [{ title: "Titles only", votes: 0 }], thumbnails: [{ timestamp: 7, votes: 0, original: false }] },
};
const fetched = [];
globalThis.fetch = async url => {
    fetched.push(url);
    const id = new URL(url).searchParams.get("videoID");
    if (id === "fffffffffff") throw new Error("offline");
    if (!(id in api)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(api[id])) };
};

const { default: Plugin } = await bundle("plugins/dearrow/index.tsx");
C.sync();

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); now += 1000; C.tick?.(); };
await settle();

const gw = (t, d) => {
    const frame = JSON.stringify({ op: 0, t, d });
    const r = C.intercept(t, frame);
    const out = r && r !== "DROP" ? r : frame;
    C.flux(t, out);
    return JSON.parse(out).d;
};
const yt = (id, title = "YOU WON'T BELIEVE THIS") => ({
    type: "video", url: `https://www.youtube.com/watch?v=${id}`, title, provider: { name: "YouTube", url: "https://www.youtube.com" },
    thumbnail: { url: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, proxy_url: `https://images-ext-1.discordapp.net/external/x/https/i.ytimg.com/vi/${id}/maxresdefault.jpg`, width: 1280, height: 720 },
    video: { url: `https://www.youtube.com/embed/${id}`, width: 1280, height: 720 },
});
const msg = (id, embeds, extra = {}) => ({ id, channel_id: "c1", content: "watch", author: { id: "8", username: "u" }, timestamp: "2026-12-18T09:00:00Z", attachments: [], embeds, ...extra });
const lastUpdate = id => injected.filter(f => f.t === "MESSAGE_UPDATE" && f.d.id === id).at(-1)?.d;
const look = e => [e.title, e.thumbnail.url === e.thumbnail.proxy_url ? e.thumbnail.url : "original"];
const items = m => (JSON.parse(C.messageMenu("Dearrow", JSON.stringify(m)) ?? "null")?.add ?? []).filter(i => ["Restore Original", "Dearrow"].includes(i.label));
const label = m => items(m).map(i => i.label);
const click = async m => { C.menuAction("Dearrow", items(m)[0].id); await settle(); };
const hooked = () => C.gatewayInterceptors.get("MESSAGE_UPDATE")?.size ?? 0;
const THUMB_A = "https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=aaaaaaaaaaa&time=12.5";

const login = id => gw("READY", { user: { id, username: "test" }, guilds: [] });
login("1");
check("nothing dearrowed: no gateway hook", hooked(), 0);
gw("MESSAGE_CREATE", msg("1", [yt("aaaaaaaaaaa")]));
await settle();
check("looked up on DeArrow", fetched, ["https://sponsor.ajay.app/api/branding?videoID=aaaaaaaaaaa"]);
check("Phoenix gets DeArrow's title (\">\" cleaned) and thumbnail", look(lastUpdate("1").embeds[0]), ["Why this works", THUMB_A]);
check("the rest of the embed kept", [lastUpdate("1").embeds[0].url, lastUpdate("1").embeds[0].thumbnail.width, lastUpdate("1").content], ["https://www.youtube.com/watch?v=aaaaaaaaaaa", 1280, "watch"]);
check("hooks Discord's updates once one is dearrowed", hooked(), 1);

gw("MESSAGE_CREATE", msg("2", [yt("aaaaaaaaaaa")]));
await settle();
check("same video again: no second lookup", fetched.length, 1);
check("same video again: dearrowed", look(lastUpdate("2").embeds[0]), ["Why this works", THUMB_A]);

gw("MESSAGE_CREATE", msg("3", [yt("bbbbbbbbbbb")]));
gw("MESSAGE_CREATE", msg("4", [yt("ccccccccccc")]));
gw("MESSAGE_CREATE", msg("5", [yt("ddddddddddd")]));
gw("MESSAGE_CREATE", msg("6", [{ type: "link", url: "https://example.com", title: "x", provider: { name: "Example" } }]));
gw("MESSAGE_CREATE", msg("7", [yt("fffffffffff")]));
gw("MESSAGE_CREATE", msg("8", [yt("ggggggggggg")]));
await settle();
check("downvoted title: only the thumbnail", look(lastUpdate("3").embeds[0]), ["YOU WON'T BELIEVE THIS", "https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=bbbbbbbbbbb&time=3"]);
check("original thumbnail: only the title", look(lastUpdate("4").embeds[0]), ["Only the title", "original"]);
check("nothing on DeArrow, a failed or missing lookup, other embeds: left alone",
    [lastUpdate("5"), lastUpdate("6"), lastUpdate("7"), lastUpdate("8"), label(msg("5", [yt("ddddddddddd")]))], [null, null, null, null, []].map(x => x ?? undefined));
check("other embeds not looked up", fetched.some(u => u.includes("example")), false);

// ---- the button: a message menu item
check("menu: Restore Original on a dearrowed message", label(msg("1", [yt("aaaaaaaaaaa")])), ["Restore Original"]);
await click(msg("1", []));
check("Restore Original: Discord's title and thumbnail back", look(lastUpdate("1").embeds[0]), ["YOU WON'T BELIEVE THIS", "original"]);
check("menu: Dearrow once restored", label(msg("1", [])), ["Dearrow"]);
check("restored: Discord's updates left alone", gw("MESSAGE_UPDATE", msg("1", [yt("aaaaaaaaaaa")], { content: "watch!" })).embeds[0].title, "YOU WON'T BELIEVE THIS");
await click(msg("1", []));
check("Dearrow: dearrowed again", look(lastUpdate("1").embeds[0]), ["Why this works", THUMB_A]);

// ---- Discord's updates and history stay dearrowed
const edited = gw("MESSAGE_UPDATE", msg("2", [yt("aaaaaaaaaaa")], { content: "edited" }));
check("Discord's update of a dearrowed message: changed before Phoenix sees it", [edited.content, look(edited.embeds[0])], ["edited", ["Why this works", THUMB_A]]);
const page = JSON.parse(C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify([msg("2", [yt("aaaaaaaaaaa")], { content: "edited" }), msg("9", [yt("aaaaaaaaaaa")])])) || "null");
check("history: a dearrowed message comes dearrowed", page && look(page[0].embeds[0]), ["Why this works", THUMB_A]);
await settle();
check("history: a new one is dearrowed after (lookup cached)", [look(lastUpdate("9").embeds[0]), fetched.length], [["Why this works", THUMB_A], 6]);
await click(msg("2", []));
check("restore after Discord's update: the updated original", [lastUpdate("2").content, lastUpdate("2").embeds[0].title], ["edited", "YOU WON'T BELIEVE THIS"]);

// ---- settings
Plugin.settings.store.dearrowByDefault = false;
injected.length = 0;
gw("MESSAGE_CREATE", msg("10", [yt("ccccccccccc")]));
await settle();
check("Dearrow videos automatically off: nothing sent, menu offers Dearrow", [lastUpdate("10"), label(msg("10", []))], [undefined, ["Dearrow"]]);
await click(msg("10", []));
check("…and Dearrow works", look(lastUpdate("10").embeds[0]), ["Only the title", "original"]);
Plugin.settings.store.dearrowByDefault = true;
Plugin.settings.store.replaceElements = 1;
gw("MESSAGE_CREATE", msg("11", [yt("eeeeeeeeeee")]));
await settle();
check("Titles only: thumbnail kept", look(lastUpdate("11").embeds[0]), ["Titles only", "original"]);
Plugin.settings.store.replaceElements = 0;
Plugin.settings.store.hideButton = true;
check("Hide button: no menu item", label(msg("1", [])), []);
Plugin.settings.store.hideButton = false;

// ---- stop
injected.length = 0;
Plugin.stop();
check("stop: dearrowed messages handed back as sent", injected.map(f => [f.d.id, f.d.embeds[0].title]).sort(),
    [["1", "YOU WON'T BELIEVE THIS"], ["10", "YOU WON'T BELIEVE THIS"], ["11", "YOU WON'T BELIEVE THIS"], ["3", "YOU WON'T BELIEVE THIS"], ["4", "YOU WON'T BELIEVE THIS"], ["9", "YOU WON'T BELIEVE THIS"]]);
check("stop: hook gone, menu gone", [hooked(), label(msg("1", []))], [0, []]);

// An old menu, an edit or a lookup completing late must not put a removed video back.
Plugin.start();
injected.length = 0;
const originalFetch = globalThis.fetch;
let complete;
globalThis.fetch = () => new Promise(resolve => { complete = () => resolve({ ok: true, json: async () => api.aaaaaaaaaaa }); });
gw("MESSAGE_CREATE", msg("20", [yt("aaaaaaaaaaa")]));
gw("MESSAGE_UPDATE", msg("20", [], { content: "link removed" }));
complete();
await settle();
check("a pending lookup cannot undo an edit", [lastUpdate("20"), label(msg("20", []))], [undefined, []]);
globalThis.fetch = originalFetch;
gw("MESSAGE_CREATE", msg("21", [yt("aaaaaaaaaaa")]));
await settle();
gw("MESSAGE_UPDATE", { id: "21", channel_id: "c1", content: "still here https://youtu.be/aaaaaaaaaaa?t=2" });
check("text edit keeping a video keeps the toggle", label(msg("21", [])), ["Restore Original"]);
const stale = items(msg("21", []))[0].id;
gw("MESSAGE_UPDATE", msg("21", [yt("ccccccccccc", "new original")]));
await settle();
check("changing the video looks it up again", lastUpdate("21").embeds[0].title, "Only the title");
C.menuAction("Dearrow", stale);
await settle();
check("an old button cannot toggle the replacement", label(msg("21", [])), ["Restore Original"]);
await click(msg("21", []));
check("the latest original comes back", lastUpdate("21").embeds[0].title, "new original");
await click(msg("21", []));
gw("MESSAGE_UPDATE", msg("21", []));
check("no toggle after the link disappears", label(msg("21", [])), []);
gw("MESSAGE_CREATE", msg("22", [yt("aaaaaaaaaaa")]));
gw("MESSAGE_CREATE", msg("23", [yt("aaaaaaaaaaa")]));
await settle();
gw("MESSAGE_CREATE", msg("25", [yt("aaaaaaaaaaa")]));
await settle();
gw("MESSAGE_UPDATE", { id: "25", channel_id: "c1", content: "deleted the link" });
check("text edit removing the link loses the toggle", label(msg("25", [])), []);
gw("MESSAGE_DELETE", { channel_id: "c1", id: "22" });
gw("MESSAGE_DELETE_BULK", { channel_id: "c1", ids: ["23"] });
injected.length = 0;
Plugin.stop();
check("stop leaves removed and deleted embeds alone", injected.length, 0);

Plugin.start();
globalThis.fetch = () => new Promise(resolve => { complete = () => resolve({ ok: true, json: async () => api.aaaaaaaaaaa }); });
gw("MESSAGE_CREATE", msg("24", [yt("aaaaaaaaaaa")]));
login("2");
complete();
await settle();
globalThis.fetch = originalFetch;
check("old account cannot leave a menu or an update", [label(msg("24", [])), lastUpdate("24")], [[], undefined]);

done();
