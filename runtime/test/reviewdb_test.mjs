// Node test: ReviewDB (read-only). "View Reviews" in the user and server menus opens the reviews
// modal; reviews come from ReviewDB's API as Vencord asks for them (warning flag, pages of 50),
// system reviews first, blocked users' left out; failures show a toast and the message as a review.
// Run: node runtime/test/reviewdb_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./quickjs_env.mjs";   // no Intl.DateTimeFormat, as in Cinder (#54 failed to load live)
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-reviewdb-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { default as Plugin, getReviews } from ${JSON.stringify(path.join(R, "plugins/reviewDB/index.tsx"))};`,
    `export { renderAll } from "cinder/ui";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
const uiSlots = new Map();
const toasts = [];
let now = 1000;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true,
    modalClose: key => { uiSlots.delete("modal:" + key); C.modalClosed(key); },
    toast: (text, kind) => { toasts.push([text, kind]); return true; },
    imageMarker: src => `[img:${src}]`,
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;

// ReviewDB's API, faked.
const sender = (id, username, extra = {}) => ({ id: +id, discordID: id, username, profilePhoto: `https://cdn.discordapp.com/avatars/${id}/a.png`, badges: [], ...extra });
const review = (id, by, comment, extra = {}) => ({ id, comment, star: 0, timestamp: 1765000000, type: 0, sender: by, ...extra });
const many = Array.from({ length: 60 }, (_, i) => review(100 + i, sender(String(900 + i), "user" + i), "review " + i));
const fetched = [];
let status = 200, offline = false;
globalThis.fetch = async url => {
    fetched.push(url);
    if (offline) throw new Error("offline");
    const u = new URL(url);
    const id = u.pathname.split("/")[4];
    const offset = +(u.searchParams.get("offset") ?? 0), limit = +(u.searchParams.get("limit") ?? 50);
    let reviews = [], count = 0;
    if (id === "42") {
        reviews = [
            review(1, sender("7", "alice"), "nice person"),
            review(2, sender("8", "blocked"), "mean words"),
            review(3, sender("9", "Warning", {}), "Spamming and writing offensive reviews will result in a ban.", { type: 3 }),
            review(4, sender("10", "bob", { badges: [{ name: "Donor", description: "d", icon: "https://cdn.discordapp.com/badge.png" }] }), "x".repeat(250)),
        ];
        count = 4;
    } else if (id === "50") { reviews = many.slice(offset, offset + limit); count = many.length; }
    return { ok: status === 200, status, json: async () => ({ message: "", reviews, updated: false, hasNextPage: false, reviewCount: count, hasOptedOut: id === "66" }) };
};

const { Plugin, getReviews, renderAll } = await import(pathToFileURL(bundle).href);
C.sync();
// READY with a blocked user (relationship type 2).
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, relationships: [{ id: "8", type: 2, user: { id: "8", username: "blocked" } }], guilds: [{ id: "77", name: "Forge", channels: [] }] } }));

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick?.(); renderAll(); };
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const slotOf = prefix => [...uiSlots].find(([k, v]) => k.startsWith(prefix) && v)?.[0];
const tree = slot => JSON.parse(uiSlots.get(slot) || "null");
const click = async (slot, label) => {
    const hit = nodes(tree(slot)).filter(x => x.click && text(x).trim() === label).pop();
    if (!hit) throw new Error(`no "${label}" in ${slot}: ${nodes(tree(slot)).filter(x => x.click).map(text).join(" | ")}`);
    C.uiClick(hit.click, 0); await settle(); await settle();
};
const images = slot => [...text(tree(slot)).matchAll(/\[img:(.*?)\]/g)].map(m => m[1]);
const close = slot => globalThis.__native.modalClose(slot.slice("modal:".length));
const menu = (navId, a, b) => JSON.parse(C.navMenu(navId, a, b)).filter(i => i.plugin === "ReviewDB");

// ---- the API, as Vencord calls it
await getReviews("42");
check("reviews URL: warning shown by default (no flags)", fetched.at(-1), "https://manti.vendicated.dev/api/reviewdb/users/42/reviews?");
Plugin.settings.store.showWarning = false;
await getReviews("42", { offset: 50, limit: 50 });
check("reviews URL: warning off, a later page", fetched.at(-1), "https://manti.vendicated.dev/api/reviewdb/users/42/reviews?flags=2&offset=50&limit=50");
Plugin.settings.store.showWarning = true;
status = 429;
let r = await getReviews("42");
check("429: Vencord's message as a system review, and a failure toast",
    [r.reviews.map(x => [x.type, x.sender.username, x.comment]), toasts.at(-1)], [[[3, "ReviewDB", "You are sending requests too fast. Wait a few seconds and try again."]], ["You are sending requests too fast. Wait a few seconds and try again.", 2]]);
status = 500;
check("other failure: Vencord's message", (await getReviews("42")).reviews[0].comment, "An Error occured while fetching reviews. Please try again later.");
status = 200; offline = true;
check("offline: network error message", (await getReviews("42")).reviews[0].comment, "Network error: Failed to connect to ReviewDB.");
offline = false;

// ---- menus
check("user menu: View Reviews", menu("user-context", "42").map(i => i.label), ["View Reviews"]);
check("server menu: View Reviews", menu("guild-context", "77").map(i => i.label), ["View Reviews"]);

// ---- the modal
toasts.length = 0;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
let modal = slotOf("modal:");
const t = () => text(tree(modal));
check("modal: opens with the user's reviews and count", [!!modal, t().includes("42's Reviews (4 Reviews)")], [true, true]);
const order = ["Spamming and writing", "nice person", "xxxxxxxxxx"].map(s => t().indexOf(s));
check("modal: system review first, then the rest in order", order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), true);
check("modal: blocked user's review left out (setting on)", t().includes("mean words"), false);
check("modal: system tag, dates on user reviews only", [t().includes("SYSTEM"), (t().match(new RegExp(new Date(1765000000 * 1000).toLocaleDateString().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), "g")) ?? []).length], [true, 2]);
check("modal: avatars and badges", images(modal), ["https://cdn.discordapp.com/avatars/9/a.png", "https://cdn.discordapp.com/avatars/7/a.png", "https://cdn.discordapp.com/avatars/10/a.png", "https://cdn.discordapp.com/badge.png"]);
check("modal: a long review cut at 200 with Read more", [t().includes("x".repeat(200) + "..."), t().includes("x".repeat(201))], [true, false]);
await click(modal, "Read more");
check("Read more: the whole review", t().includes("x".repeat(250)), true);
check("no toast on success", toasts, []);

// ---- settings
Plugin.settings.store.hideBlockedUsers = false;
Plugin.settings.store.hideTimestamps = true;
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("blocked users shown when the setting is off; no dates when hidden", [t().includes("mean words"), t().includes(new Date(1765000000 * 1000).toLocaleDateString())], [true, false]);
Plugin.settings.store.hideBlockedUsers = true;
Plugin.settings.store.hideTimestamps = false;

// ---- pages, empty and opted out
close(modal);
C.menuAction("ReviewDB", `guild-context|${menu("guild-context", "50")[0].id}`);
await settle();
modal = slotOf("modal:");
check("60 reviews: first page of 50, Page 1 of 2", [t().includes("review 49"), t().includes("review 50"), t().includes("Page 1 of 2")], [true, false, true]);
await click(modal, "Next");
check("Next: the second page", [fetched.at(-1).endsWith("offset=50&limit=50"), t().includes("review 50"), t().includes("review 49"), t().includes("Page 2 of 2")], [true, true, false, true]);
close(modal);
C.menuAction("ReviewDB", `guild-context|${menu("guild-context", "77")[0].id}`);
await settle();
modal = slotOf("modal:");
check("no reviews: Vencord's placeholder (server)", [t().includes("Forge's Reviews"), t().includes("Looks like nobody reviewed this server yet.")], [true, true]);
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "66")[0].id}`);
await settle();
modal = slotOf("modal:");
check("opted out: says so", t().includes("This user opted out of ReviewDB."), true);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
