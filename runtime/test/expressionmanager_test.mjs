// Node test: ExpressionManager's "Clone Sticker" as Vencord's: the message menu item opens the clone
// dialog (a custom name and the servers you can add the sticker to), and a click on a server clones
// it there. Server candidates and sticker slots against Vencord's getGuildCandidates /
// getGuildMaxStickerSlots, slot counts kept current by GUILD_STICKERS_UPDATE. Run:
// node runtime/test/expressionmanager_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeNative } from "./harness.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-expressionmanager-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { getGuildCandidates, getGuildMaxStickerSlots } from ${JSON.stringify(path.join(R, "plugins/expressionManager/index.tsx"))};`,
    `export { renderAll } from "cinder/ui";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

// Vencord's own (src/plugins/expressionManager/stickers.tsx), on a Discord Guild record.
const VencordLimits = { 0: 5, 1: 15, 2: 30, 3: 60 };
function vencordMaxStickerSlots(guild) {
    if (guild.features.has("MORE_STICKERS") && guild.premiumTier === 3) return 120;
    return VencordLimits[guild.premiumTier] ?? VencordLimits[0];
}

const rests = [], toasts = [], uiSlots = new Map();
let answer = () => [200, "{}", ""];
let now = 1000;
const stored = new Map();
globalThis.__native = fakeNative({
    now: () => now, pluginEnabled: () => true, toast: msg => { toasts.push(msg); return true; },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true,
    rest: (id, method, url, body, contentType) => {
        rests.push({ method, url, body, contentType });
        const [st, b, err] = answer(method, url);
        queueMicrotask(() => globalThis.__cinderRestDone(id, String(st), b, err));
        return true;
    },
    fetch: (id, method, url) => {
        queueMicrotask(() => globalThis.__cinderFetchDone(id, "200", "", "HTTP/1.1 200\r\ncontent-type: image/png", new Uint8Array([1, 2, 3]).buffer));
        return true;
    },
}, { allowErrors: /Failed to clone wavy to guild full 400/ });   // the API error the test answers with
delete globalThis.Blob; delete globalThis.File; delete globalThis.FormData;
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { getGuildCandidates, getGuildMaxStickerSlots, renderAll } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

// ---- 1. sticker slots: Vencord's table ------------------------------------------------------------
const slotCases = [];
for (const tier of [0, 1, 2, 3, undefined]) for (const features of [[], ["MORE_STICKERS"]]) slotCases.push({ tier, features });
check("sticker slots: Vencord's getGuildMaxStickerSlots",
    slotCases.map(({ tier, features }) => getGuildMaxStickerSlots({ premium_tier: tier, features })),
    slotCases.map(({ tier, features }) => vencordMaxStickerSlots({ premiumTier: tier ?? 0, features: new Set(features) })));

// ---- 2. which servers the dialog offers -----------------------------------------------------------
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
const stickers = k => Array.from({ length: k }, (_, i) => ({ id: `s${k}-${i}`, name: `s${i}` }));
const guild = (id, name, o = {}) => ({ id, name, owner_id: "9", roles: [{ id, permissions: "0" }], premium_tier: 0, features: [], stickers: [], ...o });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [
        guild("full", "Full (owner, 5/5)", { owner_id: "1", stickers: stickers(5) }),
        guild("perm", "Perm (create expressions)", { roles: [{ id: "perm", permissions: "0" }, { id: "r", permissions: P([43]) }], stickers: stickers(2) }),
        guild("none", "None (no permission)"),
        guild("manage", "Manage (manage only)", { roles: [{ id: "manage", permissions: "0" }, { id: "r", permissions: P([30]) }] }),
        guild("admin", "Admin (administrator)", { roles: [{ id: "admin", permissions: "0" }, { id: "r", permissions: P([3]) }] }),
        guild("big", "Big (tier 3, more stickers)", { owner_id: "1", premium_tier: 3, features: ["MORE_STICKERS"], stickers: stickers(61) }),
        guild("t3", "T3 (tier 3, 60/60)", { owner_id: "1", premium_tier: 3, stickers: stickers(60) }),
        guild("unknown", "Unknown (stickers not sent)", { owner_id: "1", stickers: undefined }),
    ],
    merged_members: [[], [{ user_id: "1", roles: ["r"] }], [{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["r"] }], [{ user_id: "1", roles: ["r"] }], [], [], []],
} }));
const names = () => getGuildCandidates().map(g => g.id);
check("candidates: owner or create expressions, a free slot, by name", names(), ["admin", "big", "perm", "unknown"]);
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "full", stickers: stickers(4) } }));
check("GUILD_STICKERS_UPDATE frees a slot", names(), ["admin", "big", "full", "perm", "unknown"]);
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "perm", stickers: stickers(5) } }));
check("GUILD_STICKERS_UPDATE fills one", names(), ["admin", "big", "full", "unknown"]);

// ---- 3. the message menu --------------------------------------------------------------------------
const menu = msg => JSON.parse(C.messageMenu("ExpressionManager", JSON.stringify({ id: "5", channel_id: "c", content: "", author: { id: "8" }, ...msg })) ?? "null")?.add ?? [];
const png = { id: "42", name: "wave", format_type: 1 }, lottie = { id: "44", name: "anim", format_type: 3 }, gif = { id: "45", name: "dance", format_type: 4 };
check("menu: one sticker, Lottie left out", menu({ sticker_items: [png, lottie] }).filter(i => i.id.startsWith("vc-em-clone-sticker")).map(i => i.label), ["Clone Sticker"]);
check("menu: several stickers are named", menu({ sticker_items: [png, gif] }).filter(i => i.id.startsWith("vc-em-clone-sticker")).map(i => i.label), ["Clone Sticker (wave)", "Clone Sticker (dance)"]);

// ---- 4. the dialog -------------------------------------------------------------------------------
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const tick = () => { now += 300; C.tick?.(); renderAll(); };
const modal = () => [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([k]) => k).pop();
const tree = () => JSON.parse(uiSlots.get(modal()) || "null");
const rowOf = name => nodes(tree()).find(x => x.click && text(x).trim().endsWith(name));   // (after the icon or acronym)
const typeName = v => { C.uiInput(nodes(tree()).find(x => x.t === "input").id, v); tick(); };
const posted = () => rests.filter(r => r.method === "POST").map(r => [r.url, /name="name"\r\n\r\n([^\r]*)/.exec(Buffer.from(r.body).toString("latin1"))?.[1]]);

answer = (method, url) => url === "/stickers/42"
    ? [200, JSON.stringify({ ...png, tags: "wave", description: "hi" }), ""]
    : [201, `{"id":"99","name":"x"}`, ""];
const open = async item => { C.menuAction("ExpressionManager", item.id); await settle(); tick(); };
await open(menu({ sticker_items: [png] }).find(i => i.label === "Clone Sticker"));
check("dialog: the sticker is fetched (not in any server)", rests.map(r => `${r.method} ${r.url}`), ["GET /stickers/42"]);
check("dialog: title and servers", [text(tree()).includes("Clone wave"), ["Admin (administrator)", "Big (tier 3, more stickers)", "Full (owner, 5/5)", "Unknown (stickers not sent)"].map(n => !!rowOf(n))], [true, [true, true, true, true]]);
check("dialog: name filled in", nodes(tree()).find(x => x.t === "input")?.v, "wave");
typeName("x");
check("dialog: a name under 2 characters is refused", text(tree()).includes("Name must be between 2 and 30 characters"), true);
C.uiClick(rowOf("Big (tier 3, more stickers)").click, 0); await settle(); tick();
check("clone: last valid name, to the clicked server", posted(), [["/guilds/big/stickers", "wave"]]);
check("clone: Vencord's toast", toasts.at(-1), "Successfully cloned wave to Big (tier 3, more stickers)!");
typeName("wavy");
check("dialog: a valid name clears the error", text(tree()).includes("Name must be between"), false);
answer = () => [400, JSON.stringify({ code: 30039, message: "Maximum number of stickers reached (5)" }), "HTTP 400"];   // as core/rest.cpp reports an API error
C.uiClick(rowOf("Full (owner, 5/5)").click, 0); await settle(); tick();
check("clone: new name used", posted().at(-1), ["/guilds/full/stickers", "wavy"]);
check("clone failed: Discord's message, as Vencord shows it", toasts.at(-1), "Failed to clone: Maximum number of stickers reached (5)");

// A sticker one of your servers has is taken from it (Vencord: StickersStore), no request.
rests.length = 0;
C.flux("GUILD_STICKERS_UPDATE", JSON.stringify({ op: 0, t: "GUILD_STICKERS_UPDATE", d: { guild_id: "none", stickers: [{ id: "45", name: "dance", tags: "dance", format_type: 4 }] } }));
await open(menu({ sticker_items: [png, gif] }).find(i => i.label === "Clone Sticker (dance)"));
check("dialog: a known sticker is not fetched", [rests.length, text(tree()).includes("Clone dance")], [0, true]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
